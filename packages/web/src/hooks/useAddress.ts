import { useCallback, useEffect, useState } from "react";
import type { Message, MessageReply } from "../contract";
import type { GroupDelivery, GroupMode } from "../transforms/recipients";

/** Where the message goes that somebody is writing in a thread. */
export interface Address extends GroupDelivery {
  reply?: MessageReply;
  /** A draft can outlive the loaded page with the original message. */
  replySource?: Pick<Message, "authorId" | "taskId">;
  /** Undefined while the suggestion is good enough. */
  chosen?: string[];
  /** A failed send can have different delivery from the group default. */
  chosenMode?: GroupMode;
  /** Mentions added after a manual choice. Unlike the choice, these follow edits. */
  byMention?: string[];
  /** Remember a group choice only for the same participants. */
  everyone?: string[];
  /** Applies only in an open discussion. */
  whoever?: string[];
}

const keyOf = (threadId: string) => `porta:draft-address:${threadId}`;

/** Without storage, it lasts as long as the page. */
export const addressStore = {
  get(threadId: string): Address {
    try {
      const { chosenParallel, ...address } = JSON.parse(
        localStorage.getItem(keyOf(threadId)) ?? "{}",
      );
      if (chosenParallel !== undefined)
        address.chosenMode = chosenParallel ? "parallel" : "everyone";
      return address;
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
    const { everyone, whoever, parallel, volunteers } = saved;
    return { everyone, whoever, parallel, volunteers };
  });
  useEffect(() => addressStore.set(threadId, address), [threadId, address]);
  const change = useCallback(
    (changes: Partial<Address>) =>
      setAddress((before) => ({
        ...before,
        ...("reply" in changes && { replySource: undefined }),
        ...("chosen" in changes && {
          byMention: undefined,
          chosenMode: undefined,
        }),
        ...changes,
      })),
    [],
  );
  return [address, change];
}
