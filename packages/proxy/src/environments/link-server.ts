import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { CONTRACT_VERSION } from "../contract/version.js";
import { refuseUpgrade, type UpgradeHandler } from "../upgrade.js";
import { EnvironmentLink, type LinkTiming } from "./environment-link.js";
import type {
  EnvironmentStore,
  KnownEnvironment,
} from "./environment-store.js";
import {
  DEFAULT_CONNECTION_TIMING,
  LinkConnection,
  type ConnectionTiming,
} from "./link-connection.js";
import {
  CLOSE_STOPPED,
  CONNECT_PATH,
  MAX_FRAME_BYTES,
  parseHello,
  parseHostMessage,
  parseVersion,
  TOKEN_CHALLENGE,
} from "./link-protocol.js";

export type LinkServerTiming = LinkTiming & ConnectionTiming;

const DEFAULT_TIMING: LinkServerTiming = {
  ...DEFAULT_CONNECTION_TIMING,
  graceMs: 60_000,
  callMs: 20_000,
};

/** Lets other machines connect and keeps one link for each of them. */
export class LinkServer {
  private readonly store: EnvironmentStore;
  private readonly timing: LinkServerTiming;
  private readonly links = new Map<string, EnvironmentLink>();
  private readonly listeners = new Set<(environmentId: string) => void>();
  private readonly sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
  });

  constructor(store: EnvironmentStore, timing: Partial<LinkServerTiming> = {}) {
    this.store = store;
    this.timing = { ...DEFAULT_TIMING, ...timing };
    store.on("removed", (id) => this.drop(id));
  }

  readonly handleUpgrade: UpgradeHandler = (req, socket, head) => {
    if (req.url?.split("?", 1)[0] !== CONNECT_PATH) return false;
    if (req.headers.origin !== undefined) {
      refuseUpgrade(socket, "403 Forbidden"); // Only a browser sends an origin.
      return true;
    }
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
    const environment = token && this.store.authenticate(token);
    if (!environment) {
      if (token && this.store.problem) {
        // Porta may know the machine. After a 401 it would never come back.
        refuseUpgrade(socket, "503 Service Unavailable");
        return true;
      }
      const challenge = `WWW-Authenticate: ${TOKEN_CHALLENGE}\r\n`;
      refuseUpgrade(socket, "401 Unauthorized", challenge);
      return true;
    }
    this.sockets.handleUpgrade(req, socket, head, (ws) =>
      this.accept(ws, socket, environment),
    );
    return true;
  };

  /** Undefined when the environment is unknown or was removed. */
  link(environmentId: string): EnvironmentLink | undefined {
    const known = this.links.get(environmentId);
    if (known) return known;
    const environment = this.store.get(environmentId);
    if (!environment) return undefined;
    const link = new EnvironmentLink(
      environment.name,
      environment.agents,
      this.timing,
    );
    this.links.set(environmentId, link);
    return link;
  }

  onConnected(listener: (environmentId: string) => void): () => void {
    this.listeners.add(listener);
    for (const [id, { connected }] of this.links) if (connected) listener(id);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    this.sockets.close();
    const closed = [...this.links.values()].map((link) =>
      link.close({
        code: "server_stopped",
        message: `Porta stopped. The agent may still be working on ${link.name}.`,
      }),
    );
    // What is still open never introduced itself, and must not do so now.
    for (const ws of this.sockets.clients) {
      if (ws.readyState === WebSocket.OPEN) ws.terminate();
    }
    await Promise.all(closed);
  }

  private accept(
    ws: WebSocket,
    transport: Duplex,
    environment: KnownEnvironment,
  ): void {
    const { id, name } = environment;
    let link: EnvironmentLink | undefined;
    const connection = new LinkConnection(ws, transport, name, this.timing, {
      onMessage: (message) => {
        if (link) link.receive(parseHostMessage(message));
        else link = this.greet(connection, environment, message);
      },
      onClose: () => {
        // Nothing changes when it never got to introduce itself.
        if (this.links.get(id)?.detach(connection))
          console.log(`[environments] ${name} disconnected.`);
      },
    });
  }

  private greet(
    connection: LinkConnection,
    { id, name }: KnownEnvironment,
    message: unknown,
  ): EnvironmentLink | undefined {
    const welcome = { type: "welcome", version: CONTRACT_VERSION } as const;
    if (parseVersion(message) !== CONTRACT_VERSION) {
      console.warn(
        `[environments] ${name} runs a different version of Porta. Update the older one.`,
      );
      connection.send(welcome); // So the other end can say the same there.
      void connection.close(CLOSE_STOPPED);
      return undefined;
    }
    const hello = parseHello(message);
    this.store.saveAgents(id, hello.agents);
    const link = this.link(id);
    if (!link) {
      void connection.close(CLOSE_STOPPED); // Removed while it was connecting.
      return undefined;
    }
    connection.send(welcome);
    link.attach(connection, hello);
    console.log(`[environments] ${name} connected.`);
    for (const listener of this.listeners) listener(id);
    return link;
  }

  private drop(environmentId: string): void {
    const link = this.links.get(environmentId);
    this.links.delete(environmentId);
    void link?.close({
      code: "connection_lost",
      message: `${link.name} was removed from Porta. The agent may still be working there.`,
    });
  }
}
