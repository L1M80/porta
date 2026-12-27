/**
 * Keeps one thread up to date: a snapshot over HTTP, then every change over
 * WebSocket. A lost connection continues after the last event this app has, so
 * nothing is missed and nothing appears twice.
 */

import { CONTRACT_VERSION, type ThreadFrame } from "../contract";
import {
  addOlderPage,
  applyFrame,
  fromSnapshot,
  type ThreadState,
} from "../transforms/threadState";
import { describeRetry, retryPause } from "../utils/retry";
import { ContractMismatchError, HttpError, webSocketUrl } from "./client";
import { reportPresence } from "./presence";
import { threadsApi } from "./threads";

/** Frames that arrive together are shown together. */
const FLUSH_MS = 16;

export interface FeedView {
  state: ThreadState | null;
  /** Why the thread is missing or may be out of date. */
  problem: string | null;
  /** True when trying again cannot help. */
  ended: boolean;
}

export class ThreadFeed {
  private readonly threadId: string;
  private view: FeedView = { state: null, problem: null, ended: false };
  private readonly listeners = new Set<() => void>();
  private active = false;
  private socket: WebSocket | undefined;
  private queue: ThreadFrame[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private attempts = 0;
  /** Changes when a running request must no longer have an effect. */
  private generation = 0;

  constructor(threadId: string) {
    this.threadId = threadId;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getView = (): FeedView => this.view;

  /** Connects, or connects again: a socket can be dead without knowing it. */
  readonly start = (): void => {
    if (this.view.ended) return;
    // After a break, nobody knows yet whether the line is still down.
    if (!this.active && this.view.problem) this.show({ problem: null });
    this.stop();
    this.active = true;
    this.attempts = 0;
    if (this.view.state) this.connect();
    else void this.load();
  };

  /** Keeps what is known. `start` continues from there. */
  readonly stop = (): void => {
    this.active = false;
    this.generation += 1;
    clearTimeout(this.retryTimer);
    this.closeSocket();
  };

  readonly loadOlder = async (): Promise<number> => {
    const { state } = this.view;
    if (!state?.hasMoreMessages || state.messages.length === 0) return 0;
    const page = await threadsApi.olderMessages(
      this.threadId,
      state.messages[0].seq,
    );
    const current = this.view.state;
    // A new snapshot may have replaced what this page belongs to.
    if (current?.messages[0]?.id !== state.messages[0].id) return 0;
    this.show({ state: addOlderPage(current, page) });
    return page.messages.length;
  };

  private async load(): Promise<void> {
    this.closeSocket();
    const generation = ++this.generation;
    // Anything on the page can have changed in the meantime.
    const oldest = this.view.state?.messages[0]?.seq;
    try {
      const snapshot = await threadsApi.get(this.threadId, oldest);
      if (generation !== this.generation) return;
      if (snapshot.contractVersion !== CONTRACT_VERSION) {
        this.showMismatch(snapshot.contractVersion);
        return;
      }
      this.show({ state: fromSnapshot(snapshot), problem: null });
      this.connect();
    } catch (err) {
      if (generation !== this.generation) return;
      if (err instanceof HttpError && err.status === 404) {
        this.show({ problem: "This thread does not exist.", ended: true });
        return;
      }
      if (err instanceof ContractMismatchError) {
        this.show({ problem: err.message, ended: true });
        return;
      }
      this.show({ problem: describeRetry(err) });
      this.retry(() => void this.load());
    }
  }

  private connect(): void {
    this.closeSocket();
    const { state } = this.view;
    if (!state) return;
    const socket = new WebSocket(
      webSocketUrl(`/api/threads/${this.threadId}/ws?after=${state.seq}`),
    );
    this.socket = socket;
    reportPresence(socket);
    let accepted = false;
    socket.onmessage = ({ data }) => {
      if (socket !== this.socket) return;
      accepted = true;
      this.queue.push(JSON.parse(data) as ThreadFrame);
      this.flushTimer ??= setTimeout(this.flush, FLUSH_MS);
    };
    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.flush();
      if (socket !== this.socket) return;
      this.socket = undefined;
      // A browser hides why a connection was refused. The snapshot tells.
      this.retry(() => (accepted ? this.connect() : void this.load()));
    };
  }

  private readonly flush = (): void => {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const frames = this.queue;
    this.queue = [];
    let { state } = this.view;
    for (const frame of frames) {
      if (frame.type === "deleted") {
        this.stop();
        this.show({ problem: "This thread was deleted.", ended: true });
        return;
      }
      if (frame.type === "ready") {
        this.attempts = 0;
        // The server can have been updated since the snapshot.
        if (frame.contractVersion !== CONTRACT_VERSION) {
          this.stop();
          this.showMismatch(frame.contractVersion);
          return;
        }
      }
      const next = state && applyFrame(state, frame);
      if (!next || frame.type === "reset") {
        void this.load();
        return;
      }
      state = next;
    }
    if (frames.length > 0) this.show({ state, problem: null });
  };

  private retry(work: () => void): void {
    if (!this.active) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(work, retryPause(this.attempts));
    this.attempts += 1;
  }

  private closeSocket(): void {
    const { socket } = this;
    this.socket = undefined;
    this.queue = [];
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    socket?.close();
  }

  private showMismatch(serverVersion: number): void {
    const { message } = new ContractMismatchError(serverVersion);
    this.show({ problem: message, ended: true });
  }

  private show(change: Partial<FeedView>): void {
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }
}
