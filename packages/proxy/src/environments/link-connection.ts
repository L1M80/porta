import type { Duplex } from "node:stream";
import { WebSocket, type RawData } from "ws";
import {
  CLOSE_FAILED,
  CLOSE_LOST,
  CLOSE_MALFORMED,
  MAX_FRAME_BYTES,
  type LinkMessage,
} from "./link-protocol.js";
import { ParseError, parseJson } from "../parse.js";

/** How long the other end gets to answer the closing handshake. */
const CLOSE_TIMEOUT_MS = 1_000;

export interface ConnectionTiming {
  /** Time between two signs of life. Two missing ones end the connection. */
  heartbeatMs: number;
  /** How long the first message may take. */
  greetingMs: number;
}

export const DEFAULT_CONNECTION_TIMING: ConnectionTiming = {
  heartbeatMs: 10_000,
  greetingMs: 10_000,
};

interface ConnectionHandlers {
  /**
   * Whatever this throws ends the connection. `ParseError` stands for a message
   * that breaks the protocol.
   */
  onMessage(message: unknown): void;
  /** Called once, but not after this side called `close`. */
  onClose(code: number): void;
}

/** One open WebSocket of a link, on either end. */
export class LinkConnection {
  private readonly socket: WebSocket;
  /** Whom this end talks to, for the log. */
  private readonly peer: string;
  private readonly handlers: ConnectionHandlers;
  private readonly silenceMs: number;
  private readonly heartbeat: ReturnType<typeof setInterval>;
  private readonly greeting: ReturnType<typeof setTimeout>;
  private heardAt = Date.now();
  private ended = false;

  /** @param transport What the WebSocket runs on. */
  constructor(
    socket: WebSocket,
    transport: Duplex,
    peer: string,
    timing: ConnectionTiming,
    handlers: ConnectionHandlers,
  ) {
    this.socket = socket;
    this.peer = peer;
    this.handlers = handlers;
    this.silenceMs = 2 * timing.heartbeatMs;
    this.heartbeat = setInterval(() => {
      if (this.isSilent()) this.abandon();
      else socket.ping();
    }, timing.heartbeatMs);
    this.greeting = setTimeout(() => this.abandon(), timing.greetingMs);

    // Every piece of a message counts. On a slow line, a large one can take
    // longer than a silence may last, and every ping has to wait behind it.
    transport.on("data", () => this.hear());
    socket.on("message", (data) => {
      if (this.hear()) this.read(data);
    });
    socket.on("close", (code) => this.end(code));
    // "close" follows and says all there is to say.
    socket.on("error", () => {});
  }

  /**
   * When the other end counts as gone, unless it is heard before that. This goes
   * by the clock, because timers stand still while a computer sleeps.
   */
  get expiresAt(): number {
    return this.heardAt + this.silenceMs;
  }

  /** False once the connection has ended, whoever ended it. */
  get isOpen(): boolean {
    return !this.ended;
  }

  /**
   * Returns false when the message is too large for the other end. Does nothing
   * once the connection has ended.
   */
  send(message: LinkMessage): boolean {
    if (this.ended) return true;
    const frame = JSON.stringify(message);
    if (Buffer.byteLength(frame) > MAX_FRAME_BYTES) return false;
    this.socket.send(frame);
    return true;
  }

  /** Ends the connection from this side. Resolves when the socket is closed. */
  async close(code: number): Promise<void> {
    this.stop();
    if (this.socket.readyState === WebSocket.CLOSED) return;
    const closed = new Promise((resolve) => this.socket.once("close", resolve));
    this.socket.close(code);
    const timer = setTimeout(() => this.socket.terminate(), CLOSE_TIMEOUT_MS);
    await closed;
    clearTimeout(timer);
  }

  /**
   * Notes a sign of life. After a long silence, for example while a laptop
   * slept, the other end has given this connection up. What still arrives is old
   * then, and an approval must not take effect minutes after it was given.
   */
  private hear(): boolean {
    if (!this.ended && this.isSilent()) this.abandon();
    this.heardAt = Date.now();
    return !this.ended;
  }

  private isSilent(): boolean {
    return Date.now() > this.expiresAt;
  }

  private read(data: RawData): void {
    clearTimeout(this.greeting);
    try {
      this.handlers.onMessage(parseJson(data.toString(), "A frame"));
    } catch (err) {
      // Nobody else catches it, and one machine must not stop everything else.
      const code = this.report(err);
      this.end(code);
      void this.close(code);
    }
  }

  /** Logs what went wrong, and returns the code to close with. */
  private report(err: unknown): number {
    if (err instanceof ParseError) {
      console.warn(
        `[environments] ${this.peer} sent invalid data. ${err.message}.`,
      );
      return CLOSE_MALFORMED;
    }
    console.error(
      `[environments] Could not handle a message from ${this.peer}:`,
      err,
    );
    return CLOSE_FAILED;
  }

  private abandon(): void {
    this.end(CLOSE_LOST);
    this.socket.terminate();
  }

  private end(code: number): void {
    if (this.ended) return;
    this.stop();
    this.handlers.onClose(code);
  }

  private stop(): void {
    this.ended = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.greeting);
  }
}
