/**
 * Messages on their way into a thread. Each one stays here until the thread
 * shows it, also when the human opens another thread or closes the page.
 */

import type { PostMessageRequest } from "../contract";
import type { ThreadState } from "../transforms/threadState";
import { describeError } from "../utils/describeError";
import { threadsApi } from "./threads";

export interface OutgoingMessage {
  request: PostMessageRequest;
  /** Why it is not in the thread, or why nobody knows. */
  problem?: string;
  /** Its place in the thread, once Porta has stored it. */
  seq?: number;
  /** There was no room for its pictures. As it is, it must not be sent. */
  lostImages?: boolean;
}

/** A message as the browser keeps it. */
interface StoredMessage extends OutgoingMessage {
  /** Its place among the others. */
  order: number;
}

let lastOrder = 0;

/** Each message has a key of its own, because other tabs store some as well. */
const keyOf = (threadId: string, clientMessageId: string) =>
  `porta:outbox:${threadId}:${clientMessageId}`;

function read(threadId: string): OutgoingMessage[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(keyOf(threadId, "")))
      .map((key): StoredMessage => JSON.parse(localStorage.getItem(key)!))
      .sort((a, b) => a.order - b.order)
      .map(({ request, problem, lostImages }) => {
        // The page was closed before the answer came.
        const known = problem ?? "This message may not have arrived.";
        if (!lostImages) return { request, problem: known };
        return {
          request,
          problem: `${known} Your browser had no room to keep its pictures.`,
          lostImages,
        };
      });
  } catch {
    return [];
  }
}

/** Without storage, messages last as long as the page. */
function write(threadId: string, message: OutgoingMessage): void {
  const key = keyOf(threadId, message.request.clientMessageId);
  try {
    const known = localStorage.getItem(key);
    lastOrder = Math.max(lastOrder + 1, Date.now());
    const { order }: StoredMessage = known
      ? JSON.parse(known)
      : { order: lastOrder };
    const store = (kept: OutgoingMessage) =>
      localStorage.setItem(key, JSON.stringify({ ...kept, order }));
    try {
      store(message);
    } catch (err) {
      if (!message.request.images) throw err;
      const request = { ...message.request, images: undefined };
      store({ ...message, request, lostImages: true });
    }
  } catch {
    // The browser is out of space, or keeps nothing at all.
  }
}

function forget(threadId: string, { request }: OutgoingMessage): void {
  try {
    localStorage.removeItem(keyOf(threadId, request.clientMessageId));
  } catch {
    // Then it was not stored either.
  }
}

export class Outbox {
  private readonly byThread = new Map<string, OutgoingMessage[]>();
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Returns the same list until something in it changes. */
  list(threadId: string): OutgoingMessage[] {
    let messages = this.byThread.get(threadId);
    if (!messages) {
      messages = read(threadId);
      this.byThread.set(threadId, messages);
    }
    return messages;
  }

  /** Sends a message, or the same one again. Porta stores it only once. */
  async send(threadId: string, request: PostMessageRequest): Promise<void> {
    const { clientMessageId } = request;
    this.discard(threadId, clientMessageId);
    this.save(threadId, [...this.list(threadId), { request }]);

    let result: Partial<OutgoingMessage>;
    try {
      const { message } = await threadsApi.post(threadId, request);
      result = { seq: message.seq };
    } catch (err) {
      result = { problem: `Not sent. ${describeError(err)}` };
    }
    // The thread can show a message before this answer comes. It is gone then.
    this.save(
      threadId,
      this.list(threadId).map((entry) =>
        entry.request === request ? { request, ...result } : entry,
      ),
    );
  }

  discard(threadId: string, clientMessageId: string): void {
    this.keep(
      threadId,
      ({ request }) => request.clientMessageId !== clientMessageId,
    );
  }

  /** For a thread that does not exist any more. */
  clear(threadId: string): void {
    this.keep(threadId, () => false);
  }

  /** Forgets what the thread has by now. */
  settle(threadId: string, { seq: last, messages }: ThreadState): void {
    const arrived = new Set(messages.map((message) => message.clientMessageId));
    this.keep(
      threadId,
      ({ request, seq = Infinity }) =>
        seq > last && !arrived.has(request.clientMessageId),
    );
  }

  private keep(
    threadId: string,
    isKept: (message: OutgoingMessage) => boolean,
  ): void {
    const all = this.list(threadId);
    const kept = all.filter(isKept);
    if (kept.length < all.length) this.save(threadId, kept);
  }

  private save(threadId: string, messages: OutgoingMessage[]): void {
    const before = this.list(threadId);
    this.byThread.set(threadId, messages);
    const ids = new Set(messages.map((entry) => entry.request.clientMessageId));
    for (const entry of before) {
      if (!ids.has(entry.request.clientMessageId)) forget(threadId, entry);
    }
    for (const entry of messages) {
      if (before.includes(entry)) continue;
      if (entry.seq === undefined) write(threadId, entry);
      else forget(threadId, entry);
    }
    for (const listener of this.listeners) listener();
  }
}

export const outbox = new Outbox();
