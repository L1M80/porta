import { randomUUID } from "node:crypto";
import type { Duplex } from "node:stream";
import { WebSocket } from "ws";
import type { AgentAdapter } from "../adapters/types.js";
import { CONTRACT_VERSION } from "../contract/version.js";
import { connectUrl } from "./connect-url.js";
import { HostedAgents } from "./hosted-agents.js";
import {
  DEFAULT_CONNECTION_TIMING,
  LinkConnection,
  type ConnectionTiming,
} from "./link-connection.js";
import {
  CLOSE_REPLACED,
  CLOSE_STOPPED,
  MAX_FRAME_BYTES,
  parseServerMessage,
  parseWelcome,
  TOKEN_CHALLENGE,
} from "./link-protocol.js";

export interface HostTiming extends ConnectionTiming {
  /** Delay before the first new attempt. It doubles with every failure. */
  retryMs: number;
  maxRetryMs: number;
  /** How long a result waits for the server to confirm it. */
  keepResultMs: number;
  /** How long the server may take to answer when an agent uses a tool. */
  toolMs: number;
}

const DEFAULT_TIMING: HostTiming = {
  ...DEFAULT_CONNECTION_TIMING,
  retryMs: 1_000,
  maxRetryMs: 30_000,
  keepResultMs: 24 * 60 * 60_000,
  toolMs: 30_000,
};

export interface EnvironmentHostOptions {
  /** Address of the Porta server, such as https://porta.example.com. */
  url: string;
  token: string;
  /** Sends the token without encryption if the address says so. */
  allowInsecure?: boolean;
  /** The agents to offer. The host closes them. */
  adapters: AgentAdapter[];
  /** Further request headers, for a gateway in front of the server. */
  headers?: Record<string, string>;
  /** Called when trying again cannot help. The message says what to do. */
  onGiveUp: (message: string) => void;
  timing?: Partial<HostTiming>;
}

/**
 * Porta on another machine. It listens on no port: it dials out to the Porta
 * server, offers the agents of this machine and comes back after every
 * interruption.
 */
export class EnvironmentHost {
  private readonly options: EnvironmentHostOptions;
  private readonly url: URL;
  private readonly timing: HostTiming;
  private readonly agents: HostedAgents;
  private readonly instanceId = randomUUID();
  private socket: WebSocket | undefined;
  private connection: LinkConnection | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private attempts = 0;
  private lastProblem: string | undefined;
  private stopped = false;

  /** Throws when the address or the token cannot be used. */
  constructor(options: EnvironmentHostOptions) {
    this.options = options;
    this.url = connectUrl(options.url, options.allowInsecure);
    if (!/^[\w-]+$/.test(options.token)) {
      throw new Error(
        "The connection token is not valid. Copy the whole token from Porta, without spaces.",
      );
    }
    this.timing = { ...DEFAULT_TIMING, ...options.timing };
    const { keepResultMs, toolMs } = this.timing;
    this.agents = new HostedAgents(options.adapters, keepResultMs, toolMs);
  }

  start(): void {
    this.connect();
  }

  /**
   * Leaves the server first and closes the agents after that. Some runs go on
   * without this program, so the server must not take this for their end.
   */
  async close(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    if (this.connection) await this.connection.close(CLOSE_STOPPED);
    else this.socket?.terminate();
    this.agents.disconnected();
    await Promise.all(this.options.adapters.map((adapter) => adapter.close()));
  }

  private connect(): void {
    const { host } = this.url;
    const socket = new WebSocket(this.url, {
      headers: {
        ...this.options.headers,
        Authorization: `Bearer ${this.options.token}`,
      },
      handshakeTimeout: this.timing.greetingMs,
      maxPayload: MAX_FRAME_BYTES,
      perMessageDeflate: false,
    });
    this.socket = socket;

    let problem: string | undefined;
    const onFailed = () =>
      this.retry(`Could not connect to ${host}: ${problem}.`);
    socket.on("unexpected-response", (_request, { statusCode, headers }) => {
      if (
        statusCode === 401 &&
        headers["www-authenticate"] === TOKEN_CHALLENGE
      ) {
        this.giveUp(
          `${host} does not accept this machine's token. Add the machine again in Porta and start it with the new token.`,
        );
      }
      problem = `it answered with HTTP ${statusCode}`;
      socket.terminate();
    });
    socket.on("error", (err: NodeJS.ErrnoException) => {
      // Node leaves the message empty when it tried several addresses.
      problem ??= err.message || err.code;
    });
    socket.once("close", onFailed);
    socket.once("upgrade", ({ socket: transport }) => {
      socket.once("open", () => {
        socket.off("close", onFailed);
        this.greet(socket, transport);
      });
    });
  }

  private greet(socket: WebSocket, transport: Duplex): void {
    const { host } = this.url;
    let connectedAt: number | undefined;
    const connection = new LinkConnection(
      socket,
      transport,
      host,
      this.timing,
      {
        onMessage: (message) => {
          if (connectedAt !== undefined) {
            this.agents.receive(connection, parseServerMessage(message));
            return;
          }
          const { version } = parseWelcome(message);
          if (version !== CONTRACT_VERSION) {
            const older = version > CONTRACT_VERSION ? "this machine" : host;
            this.giveUp(
              `${host} and this machine run different versions of Porta. Update Porta on ${older}, then start it here again.`,
            );
            void connection.close(CLOSE_STOPPED);
            return;
          }
          connectedAt = Date.now();
          this.lastProblem = undefined;
          console.log(`[environments] Connected to ${host}.`);
        },
        onClose: (code) => {
          this.connection = undefined;
          this.agents.disconnected();
          if (code === CLOSE_REPLACED) {
            this.giveUp(
              `Another program connected to ${host} with the token of this machine. Add each machine in Porta and give it a token of its own.`,
            );
          }
          // A connection that never lasts must not come back at full speed.
          if (
            connectedAt &&
            Date.now() - connectedAt > this.timing.maxRetryMs
          ) {
            this.attempts = 0;
          }
          this.retry(`Lost the connection to ${host}.`);
        },
      },
    );
    this.connection = connection;
    connection.send({
      type: "hello",
      version: CONTRACT_VERSION,
      instanceId: this.instanceId,
      agents: this.options.adapters.map(
        ({ id, name, handle, capabilities }) => ({
          adapterId: id,
          name,
          handle,
          capabilities,
        }),
      ),
    });
  }

  private retry(problem: string): void {
    if (this.stopped) return;
    if (problem !== this.lastProblem) {
      console.warn(`[environments] ${problem} Porta keeps trying.`);
      this.lastProblem = problem;
    }
    const { retryMs, maxRetryMs } = this.timing;
    const delay = Math.min(maxRetryMs, retryMs * 2 ** this.attempts);
    this.attempts += 1;
    // The random part keeps several machines from coming back all at once.
    this.retryTimer = setTimeout(
      () => this.connect(),
      delay * (0.5 + Math.random() / 2),
    );
  }

  private giveUp(message: string): void {
    if (this.stopped) return;
    this.stopped = true;
    this.options.onGiveUp(message);
  }
}
