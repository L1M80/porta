/** One client connection to a Codex app server. */

import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { connect } from "node:net";
import { WebSocket } from "ws";
import { AgentProcess, type AgentCommand } from "../agent-process.js";
import { AdapterError, toRunError } from "../types.js";
import type { Notification, RequestId, ServerRequest } from "./protocol.js";

export interface ConnectionEvents {
  onMessage?: (message: Notification | ServerRequest) => void;
  /** Called once, after the last message. */
  onClose?: (reason: AdapterError) => void;
}

interface Transport {
  send(message: Record<string, unknown>): void;
  /** A process has ended when this resolves. */
  close(): Promise<void>;
}

interface Waiting {
  resolve: (result: unknown) => void;
  reject: (reason: AdapterError) => void;
}

/** Codex only writes the version to its logs. */
const CLIENT = { name: "porta", title: "Porta", version: "1" };

export class CodexConnection {
  /** Of Codex, such as "0.177.4". */
  version: string | undefined;

  private readonly waiting = new Map<number, Waiting>();
  private transport!: Transport;
  private events: ConnectionEvents = {};
  private lastId = 0;
  private ended: AdapterError | undefined;

  private constructor(
    /** The user's own Codex clients can be connected to the same server. */
    readonly shared: boolean,
  ) {}

  /** Starts a server that only this connection uses. */
  static async start(
    { command, args = [] }: AgentCommand,
    env: NodeJS.ProcessEnv,
    timeoutMs: number,
    events: ConnectionEvents = {},
  ): Promise<CodexConnection> {
    const connection = new CodexConnection(false);
    let cause = "";
    let agent: AgentProcess;
    try {
      agent = new AgentProcess({
        command,
        args: [...args, "app-server"],
        env,
        onMessage: (message) => connection.receive(message),
        onExit: (reason) => {
          cause ||= causeIn(reason);
          connection.end(
            new AdapterError(
              "agent_error",
              `Codex stopped unexpectedly. ${cause}`.trim(),
            ),
          );
        },
      });
    } catch (err) {
      const { code, message } = toRunError(err);
      throw new AdapterError(code, `${message} Install Codex, then try again.`);
    }
    connection.transport = {
      send: (message) => agent.send(message),
      close: () => agent.stop(),
    };

    const timer = setTimeout(() => {
      cause = "It did not answer in time.";
      agent.kill();
    }, timeoutMs);
    try {
      return await connection.introduce(events);
    } catch {
      await agent.stop();
      throw new AdapterError(
        "agent_unavailable",
        `Codex could not start its app server. Update Codex, then try again. ${cause}`.trim(),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Connects to the server that the user's own Codex clients share. Undefined
   * when there is none, or when it does not answer.
   */
  static async join(
    socketPath: string,
    timeoutMs: number,
    events: ConnectionEvents = {},
  ): Promise<CodexConnection | undefined> {
    // When this path is too long for a socket, Codex leaves a link to another.
    const address = await realpath(socketPath).catch(() => undefined);
    if (!address) return undefined;

    const connection = new CodexConnection(true);
    const stream = connect(address);
    // Nobody else listens before the WebSocket has taken over.
    stream.on("error", () => {});
    const timer = setTimeout(
      () => stream.destroy(new Error("Codex did not answer in time.")),
      timeoutMs,
    );
    try {
      await once(stream, "connect");
      const socket = new WebSocket("ws://localhost/", {
        createConnection: () => stream,
      });
      connection.transport = {
        send: (message) => socket.send(JSON.stringify(message)),
        close: async () => socket.close(),
      };
      socket.on("error", () => {}); // "close" follows.
      socket.on("close", () =>
        connection.end(
          new AdapterError(
            "connection_lost",
            "Porta lost the connection to Codex.",
          ),
        ),
      );
      socket.on("message", (data) => {
        try {
          connection.receive(JSON.parse(String(data)));
        } catch {
          // Not a message of this protocol.
        }
      });
      await once(socket, "open");
      return await connection.introduce(events);
    } catch {
      // The socket file can be older than the server that made it.
      stream.destroy();
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Nobody answers here any more, because a process or a socket is gone. */
  get isOver(): boolean {
    return this.ended !== undefined;
  }

  /** Rejects with an `AdapterError` when Codex refuses or the connection ends. */
  request<T>(method: string, params: object): Promise<T> {
    return new Promise<unknown>((resolve, reject) => {
      if (this.ended) {
        reject(this.ended);
        return;
      }
      const id = ++this.lastId;
      this.waiting.set(id, { resolve, reject });
      this.transport.send({ id, method, params });
    }) as Promise<T>;
  }

  respond(id: RequestId, result: unknown): void {
    this.transport.send({ id, result });
  }

  /** Codex goes on as if the human had said no. */
  refuse(id: RequestId): void {
    const error = { code: -32601, message: "Porta cannot show this request." };
    this.transport.send({ id, error });
  }

  /** A process of its own has let go of its sessions when this resolves. */
  async close(): Promise<void> {
    this.end(
      new AdapterError(
        "server_stopped",
        "Porta was stopped while Codex was working.",
      ),
    );
    await this.transport.close();
  }

  private async introduce(events: ConnectionEvents): Promise<this> {
    const { userAgent } = await this.request<{ userAgent: string }>(
      "initialize",
      {
        clientInfo: CLIENT,
        capabilities: { experimentalApi: true },
      },
    );
    this.version = /\/(\S+)/.exec(userAgent)?.[1];
    this.transport.send({ method: "initialized" });
    this.events = events;
    return this;
  }

  private receive(message: object): void {
    if (this.ended) return;
    if ("method" in message) {
      this.events.onMessage?.(message as Notification | ServerRequest);
      return;
    }
    const { id, result, error } = message as {
      id: number;
      result?: unknown;
      error?: { message: string };
    };
    const waiting = this.waiting.get(id);
    this.waiting.delete(id);
    if (error) waiting?.reject(explain(error.message));
    else waiting?.resolve(result);
  }

  private end(reason: AdapterError): void {
    if (this.ended) return;
    this.ended = reason;
    for (const { reject } of this.waiting.values()) reject(reason);
    this.waiting.clear();
    this.events.onClose?.(reason);
  }
}

/** Codex does not know the method. */
export class TooOldError extends AdapterError {
  constructor() {
    super(
      "agent_error",
      "This version of Codex is too old for that. Update Codex, then try again.",
    );
  }
}

/** Codex has one error code for all of these, so only the text tells. */
function explain(message: string): AdapterError {
  if (message.includes("unknown variant")) return new TooOldError();
  if (message.includes("already has an active writer")) {
    return new AdapterError(
      "session_busy",
      "This session is open in another Codex client.",
    );
  }
  if (
    /^(failed to read thread: invalid thread-store request: )?(no rollout found|thread not (loaded|found)|thread \S+ is not materialized|invalid (thread|session) id)/.test(
      message,
    )
  ) {
    return new AdapterError(
      "session_not_found",
      "Codex does not have this session. It may have been deleted.",
    );
  }
  return new AdapterError("agent_error", message);
}

/** The line that says why Codex ended. It also prints warnings and logs. */
function causeIn(output: string): string {
  return (
    output
      .replace(/\u001b\[[\d;]*m/g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^(error\b|It ended with )|panicked at/i.test(line))
      .at(-1) ?? ""
  );
}
