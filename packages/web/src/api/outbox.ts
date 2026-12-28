/**
 * Messages on their way to a chat. Each one stays here until the chat shows it,
 * also when the human opens another chat or closes the page.
 */

import type { Attachment, MessageReply } from "../contract";
import { describeError } from "../utils/describeError";

/** What a message has, whoever gets it. */
export interface OutgoingRequest {
  /** Tells the message from every other one, also when it is sent again. */
  clientMessageId: string;
  text: string;
  images?: Attachment[];
  replyTo?: MessageReply;
}

export interface OutgoingMessage<
  R extends OutgoingRequest = OutgoingRequest,
  A = unknown,
> {
  request: R;
  /** Why it did not arrive, or why nobody knows. */
  problem?: string;
  /** What came back when the message arrived. The chat shows it in a moment. */
  accepted?: A;
  /** There was no room for its pictures. As it is, it must not be sent. */
  lostImages?: boolean;
}

/** A message as the browser keeps it. */
interface StoredMessage<R extends OutgoingRequest> extends OutgoingMessage<
  R,
  never
> {
  /** Its place among the others. */
  order: number;
}

let lastOrder = 0;

/** Each message has a key of its own, because other tabs store some as well. */
const keyOf = (chatId: string, clientMessageId: string) =>
  `porta:outbox:${chatId}:${clientMessageId}`;

function read<R extends OutgoingRequest>(
  chatId: string,
): OutgoingMessage<R, never>[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(keyOf(chatId, "")))
      .map((key): StoredMessage<R> => JSON.parse(localStorage.getItem(key)!))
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
function write(chatId: string, message: OutgoingMessage): void {
  const key = keyOf(chatId, message.request.clientMessageId);
  try {
    const known = localStorage.getItem(key);
    lastOrder = Math.max(lastOrder + 1, Date.now());
    const { order } = known ? JSON.parse(known) : { order: lastOrder };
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

function forget(chatId: string, { request }: OutgoingMessage): void {
  try {
    localStorage.removeItem(keyOf(chatId, request.clientMessageId));
  } catch {
    // Then it was not stored either.
  }
}

export class Outbox<R extends OutgoingRequest, A> {
  private readonly byChat = new Map<string, OutgoingMessage<R, A>[]>();
  private readonly listeners = new Set<() => void>();
  private readonly deliver: (chatId: string, request: R) => Promise<A>;

  /**
   * @param deliver Hands over a message. The one who gets it twice, with the
   *   same ID, must take it only once.
   */
  constructor(deliver: (chatId: string, request: R) => Promise<A>) {
    this.deliver = deliver;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Returns the same list until something in it changes. */
  list(chatId: string): OutgoingMessage<R, A>[] {
    let messages = this.byChat.get(chatId);
    if (!messages) {
      messages = read<R>(chatId);
      this.byChat.set(chatId, messages);
    }
    return messages;
  }

  /**
   * Sends a message, or the same one again. Resolves to what came back, or to
   * undefined when it failed.
   */
  async send(chatId: string, request: R): Promise<A | undefined> {
    this.discard(chatId, request.clientMessageId);
    this.save(chatId, [...this.list(chatId), { request }]);

    let result: Partial<OutgoingMessage<R, A>>;
    try {
      result = { accepted: await this.deliver(chatId, request) };
    } catch (err) {
      result = { problem: `Failed to send: ${describeError(err)}` };
    }
    // The chat can show a message before this answer comes. It is gone then.
    this.save(
      chatId,
      this.list(chatId).map((entry) =>
        entry.request === request ? { request, ...result } : entry,
      ),
    );
    return result.accepted;
  }

  discard(chatId: string, clientMessageId: string): void {
    this.settle(
      chatId,
      ({ request }) => request.clientMessageId === clientMessageId,
    );
  }

  /** For a chat that does not exist any more. */
  clear(chatId: string): void {
    this.settle(chatId, () => true);
  }

  /** Forgets the messages that the chat has by now. */
  settle(
    chatId: string,
    hasArrived: (message: OutgoingMessage<R, A>) => boolean,
  ): void {
    const all = this.list(chatId);
    const kept = all.filter((message) => !hasArrived(message));
    if (kept.length < all.length) this.save(chatId, kept);
  }

  private save(chatId: string, messages: OutgoingMessage<R, A>[]): void {
    const before = this.list(chatId);
    this.byChat.set(chatId, messages);
    const ids = new Set(messages.map((entry) => entry.request.clientMessageId));
    for (const entry of before) {
      if (!ids.has(entry.request.clientMessageId)) forget(chatId, entry);
    }
    for (const entry of messages) {
      if (before.includes(entry)) continue;
      if (entry.accepted === undefined) write(chatId, entry);
      else forget(chatId, entry);
    }
    for (const listener of this.listeners) listener();
  }
}
