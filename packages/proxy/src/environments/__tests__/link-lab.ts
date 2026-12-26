/** A Porta server, other machines, and a network between them that can fail. */

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import {
  connect,
  createServer as createTcpServer,
  type AddressInfo,
  type Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { WebSocket } from "ws";
import type { AgentAdapter, RunRequest } from "../../adapters/types.js";
import type { ApprovalRequest, EnvironmentInfo } from "../../contract/index.js";
import {
  ScriptedAdapter,
  type ScriptedAdapterOptions,
  type ScriptTools,
} from "../../testing/scripted-adapter.js";
import { EnvironmentDirectory } from "../directory.js";
import { EnvironmentHost, type HostTiming } from "../environment-host.js";
import { EnvironmentStore } from "../environment-store.js";
import { CONNECT_PATH } from "../link-protocol.js";
import { LinkServer, type LinkServerTiming } from "../link-server.js";

// A busy computer can stall for seconds. Only a failing test waits this long.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

export const waitFor = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: 15_000, interval: 2 });

const portOf = (server: Server) => (server.address() as AddressInfo).port;

const listen = (server: Server) =>
  new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

/** Between two pieces of data on a slow line. */
const CHUNK_MS = 5;

/** The way from one machine to the server. Loses data when a test says so. */
export class Network {
  /** Swallows what the server sends. */
  losesOrders = false;
  /** Swallows what the machine sends. */
  losesAnswers = false;
  /** What arrives at a time. Set it once, because it must not change midway. */
  chunkBytes = Infinity;
  /** When the machine tried to connect, in milliseconds. */
  readonly attempts: number[] = [];
  private up = true;
  private readonly sockets = new Set<Socket>();
  private readonly relay: Server;

  constructor(target: Server) {
    this.relay = createTcpServer({ noDelay: true }, (near) => {
      this.attempts.push(performance.now());
      if (!this.up) {
        near.destroy();
        return;
      }
      const far = connect({
        port: portOf(target),
        host: "127.0.0.1",
        noDelay: true,
      });
      const toServer = this.lane(far);
      const toMachine = this.lane(near);
      near.on("data", (chunk) => this.losesAnswers || toServer(chunk));
      far.on("data", (chunk) => this.losesOrders || toMachine(chunk));
      this.join(near, far);
      this.join(far, near);
    });
  }

  async open(): Promise<void> {
    await listen(this.relay);
  }

  get port(): number {
    return portOf(this.relay);
  }

  cut(): void {
    this.up = false;
    for (const socket of this.sockets) socket.destroy();
  }

  restore(): void {
    this.up = true;
    this.losesOrders = false;
    this.losesAnswers = false;
  }

  close(): void {
    this.cut();
    this.relay.close();
  }

  /** One direction. What goes in first comes out first, however slowly. */
  private lane(to: Socket): (data: Buffer) => void {
    let sent = Promise.resolve();
    return (data) => {
      if (this.chunkBytes === Infinity) {
        to.write(data);
        return;
      }
      sent = sent.then(async () => {
        for (let at = 0; at < data.length; at += this.chunkBytes) {
          to.write(data.subarray(at, at + this.chunkBytes));
          await new Promise((resolve) => setTimeout(resolve, CHUNK_MS));
        }
      });
    };
  }

  private join(socket: Socket, other: Socket): void {
    this.sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => {
      this.sockets.delete(socket);
      other.end();
    });
  }
}

export class Machine {
  readonly id: string;
  readonly token: string;
  readonly network: Network;
  /** Why the program stopped trying. */
  readonly gaveUp: string[] = [];
  /** The agents that the program leaves out. */
  agentsOff: EnvironmentInfo["agentsOff"];
  host!: EnvironmentHost;
  private readonly lab: LinkLab;

  constructor(lab: LinkLab, id: string, token: string, network: Network) {
    this.lab = lab;
    this.id = id;
    this.token = token;
    this.network = network;
  }

  /** Starts the program, or another one after `host.close()`. */
  start(adapters: AgentAdapter[], timing: Partial<HostTiming> = {}): void {
    this.host = new EnvironmentHost({
      url: `ws://127.0.0.1:${this.network.port}`,
      token: this.token,
      adapters,
      agentsOff: this.agentsOff,
      onGiveUp: (message) => this.gaveUp.push(message),
      timing: { retryMs: 2, maxRetryMs: 20, ...timing },
    });
    this.lab.hosts.push(this.host);
    this.host.start();
  }

  get connected(): boolean {
    return this.lab.links.link(this.id)?.connected ?? false;
  }

  async online(): Promise<void> {
    await waitFor(() => expect(this.connected).toBe(true));
  }

  async offline(): Promise<void> {
    await waitFor(() => expect(this.connected).toBe(false));
  }

  /** The agent as the rest of the server sees it. */
  agent(adapterId: string): AgentAdapter {
    const adapter = this.lab.directory.find({
      environmentId: this.id,
      adapterId,
    });
    if (!adapter) throw new Error(`No agent ${adapterId} on ${this.id}`);
    return adapter;
  }
}

export class LinkLab {
  readonly folder = mkdtempSync(join(tmpdir(), "porta-link-"));
  readonly hosts: EnvironmentHost[] = [];
  store!: EnvironmentStore;
  links!: LinkServer;
  directory!: EnvironmentDirectory;
  private readonly http: HttpServer = createServer();
  private readonly networks: Network[] = [];
  private readonly clients: RawClient[] = [];
  private readonly timing: Partial<LinkServerTiming>;
  private readonly local: AgentAdapter[];

  private constructor(
    timing: Partial<LinkServerTiming>,
    local: AgentAdapter[],
  ) {
    this.timing = timing;
    this.local = local;
    this.http.on("upgrade", (req, socket, head) => {
      if (!this.links.handleUpgrade(req, socket, head)) socket.destroy();
    });
    this.build();
  }

  static async open(
    timing: Partial<LinkServerTiming> = {},
    local: AgentAdapter[] = [],
  ): Promise<LinkLab> {
    const lab = new LinkLab(timing, local);
    await listen(lab.http);
    return lab;
  }

  get port(): number {
    return portOf(this.http);
  }

  /** Adds a machine whose program is not running yet. */
  async addMachine(name: string): Promise<Machine> {
    const network = new Network(this.http);
    await network.open();
    this.networks.push(network);
    const { environment, token } = this.store.add(name);
    return new Machine(this, environment.id, token, network);
  }

  async connectMachine(
    name: string,
    adapters: AgentAdapter[],
    timing?: Partial<HostTiming>,
  ): Promise<Machine> {
    const machine = await this.addMachine(name);
    machine.start(adapters, timing);
    await machine.online();
    return machine;
  }

  /** A client that says only what a test tells it to. */
  connectRaw(headers: Record<string, string>, path = CONNECT_PATH): RawClient {
    const client = new RawClient(`ws://127.0.0.1:${this.port}${path}`, headers);
    this.clients.push(client);
    return client;
  }

  /** Replaces everything on the server's side, as a new process would. */
  async restartServer(): Promise<void> {
    await this.links.close();
    this.build();
  }

  async close(): Promise<void> {
    await Promise.all(this.hosts.map((host) => host.close()));
    await this.directory.close();
    for (const client of this.clients) client.socket.terminate();
    for (const network of this.networks) network.close();
    this.http.closeAllConnections();
    await new Promise((resolve) => this.http.close(resolve));
    rmSync(this.folder, { recursive: true, force: true, maxRetries: 3 });
  }

  private build(): void {
    this.store = new EnvironmentStore(this.folder);
    this.links = new LinkServer(this.store, this.timing);
    this.directory = new EnvironmentDirectory({
      name: "Desktop",
      adapters: this.local,
      store: this.store,
      links: this.links,
      statusMs: 200,
    });
  }
}

export class RawClient {
  readonly socket: WebSocket;
  readonly received: Record<string, unknown>[] = [];
  /** HTTP status of a refused upgrade. */
  refused: number | undefined;
  closeCode: number | undefined;

  constructor(url: string, headers: Record<string, string>) {
    this.socket = new WebSocket(url, { headers });
    this.socket.on("message", (data) =>
      this.received.push(JSON.parse(String(data))),
    );
    this.socket.on("unexpected-response", (_request, { statusCode }) => {
      this.refused = statusCode;
      this.socket.terminate();
    });
    this.socket.on("error", () => {});
    this.socket.on("close", (code) => {
      this.closeCode = code;
    });
  }

  async opened(): Promise<this> {
    await waitFor(() => expect(this.socket.readyState).toBe(WebSocket.OPEN));
    return this;
  }

  async closed(): Promise<number> {
    return waitFor(() => {
      expect(this.closeCode).toBeDefined();
      return this.closeCode!;
    });
  }

  send(message: unknown): void {
    this.socket.send(JSON.stringify(message));
  }

  async message(type: string): Promise<Record<string, unknown>> {
    return waitFor(() => {
      const found = this.received.find((message) => message.type === type);
      expect(found).toBeDefined();
      return found!;
    });
  }
}

export interface Turn extends ScriptTools {
  finish(answer: string): void;
}

/** An agent whose turns a test drives step by step. */
export class DrivenAgent extends ScriptedAdapter {
  private readonly turns: Turn[] = [];

  constructor(options: Omit<ScriptedAdapterOptions, "script"> = {}) {
    super({
      ...options,
      script: (tools) =>
        new Promise((finish, reject) => {
          const ask = (request: ApprovalRequest) => {
            const answer = tools.ask(request);
            answer.catch(() => {}); // The turn can end before anybody answers.
            return answer;
          };
          this.turns.push({ ...tools, ask, finish });
          tools.signal.addEventListener("abort", () =>
            reject(new Error("canceled")),
          );
        }),
    });
  }

  /** Waits for a turn to begin. The first one has number 1. */
  async turn(number = 1): Promise<Turn> {
    return waitFor(() => {
      expect(this.turns.length).toBeGreaterThanOrEqual(number);
      return this.turns[number - 1];
    });
  }
}

export const runRequest = (
  overrides: Partial<RunRequest> = {},
): RunRequest => ({
  runId: `run_${randomUUID()}`,
  cwd: "/work/porta",
  prompt: "Review the design",
  promptId: randomUUID(),
  access: "ask",
  ...overrides,
});

export const commandApproval = (id = "a1"): ApprovalRequest => ({
  id,
  kind: "command",
  title: "Run this command?",
  subject: "touch notes.txt",
  options: [
    { id: "yes", intent: "allow", label: "Allow" },
    { id: "no", intent: "deny", label: "Deny" },
  ],
});
