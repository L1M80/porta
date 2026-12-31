import { useCallback, useEffect, useState } from "react";
import type { Message, MessageReply } from "../contract";

/** Where the message goes that somebody is writing in a thread. */
export interface Address {
  reply?: MessageReply;
  /** A draft can outlive the loaded page with the original message. */
  replySource?: Pick<Message, "authorId" | "taskId">;
  /** Undefined while the suggestion is good enough. */
  chosen?: string[];
  /** A failed send can have different delivery from the group default. */
  chosenParallel?: boolean;
  /** Mentions added after a manual choice. Unlike the choice, these follow edits. */
  byMention?: string[];
  /** Remember a group choice only for the same participants. */
  everyone?: string[];
  /** Applies only in an open discussion. */
  whoever?: string[];
  parallel?: boolean;
}

const keyOf = (threadId: string) => `porta:draft-address:${threadId}`;

/** Without storage, it lasts as long as the page. */
export const addressStore = {
  get(threadId: string): Address {
    try {
      return JSON.parse(localStorage.getItem(keyOf(threadId)) ?? "{}");
    } catch {
      return {};
    }
  },
  set(threadId: string, address: Address): void {
    const stored = JSON.stringify(address);
    if (stored === "{}") return addressStore.delete(threadId);
    try {
      localStorage.setItem(keyOf(threadId), stored);
    } catch {
      // The browser is out of space, or keeps nothing at all.
    }
  },
  delete(threadId: string): void {
    try {
      localStorage.removeItem(keyOf(threadId));
    } catch {
      // Then it was not stored either.
    }
  },
};

/**
 * Kept as long as the text of the message. Without it, the text would go to
 * another agent once the human comes back to it.
 */
export function useAddress(
  threadId: string,
  hasMessage: boolean,
): [Address, (changes: Partial<Address>) => void] {
  const [address, setAddress] = useState<Address>(() => {
    const saved = addressStore.get(threadId);
    if (hasMessage) return saved;
    const { everyone, whoever, parallel } = saved;
    return { everyone, whoever, parallel };
  });
  useEffect(() => addressStore.set(threadId, address), [threadId, address]);
  const change = useCallback(
    (changes: Partial<Address>) =>
      setAddress((before) => ({
        ...before,
        ...("reply" in changes && { replySource: undefined }),
        ...("chosen" in changes && {
          byMention: undefined,
          chosenParallel: undefined,
        }),
        ...changes,
      })),
    [],
  );
  return [address, change];
}
