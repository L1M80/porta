import type { ChatMessage } from "../types";

export interface MergeOptimisticMessagesResult {
  messages: ChatMessage[];
  confirmedOptimisticIds: string[];
  hasUnconfirmedOptimistic: boolean;
}

export function isUnconfirmedOptimisticMessage(msg: ChatMessage): boolean {
  return msg.optimisticState === "unconfirmed";
}

/**
 * Reconcile optimistic user messages against the client IDs that the server
 * puts on confirmed user messages.
 */
export function mergeOptimisticMessages(
  serverMessages: ChatMessage[],
  optimisticMessages: ChatMessage[],
): MergeOptimisticMessagesResult {
  if (optimisticMessages.length === 0) {
    return {
      messages: serverMessages,
      confirmedOptimisticIds: [],
      hasUnconfirmedOptimistic: false,
    };
  }

  const confirmedOptimisticIds = serverMessages.flatMap((msg) =>
    msg.role === "user" && msg.optimisticId ? [msg.optimisticId] : [],
  );
  const confirmedIdSet = new Set(confirmedOptimisticIds);

  const remainingOptimisticMessages = optimisticMessages.filter(
    (msg) =>
      !(
        msg.role === "user" &&
        msg.optimisticId &&
        confirmedIdSet.has(msg.optimisticId)
      ),
  );

  return {
    messages: [...serverMessages, ...remainingOptimisticMessages],
    confirmedOptimisticIds,
    hasUnconfirmedOptimistic: remainingOptimisticMessages.some(
      isUnconfirmedOptimisticMessage,
    ),
  };
}
