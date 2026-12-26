import { useLayoutEffect, useSyncExternalStore } from "react";
import { outbox, type OutgoingMessage } from "../api/outbox";
import type { ThreadState } from "../transforms/threadState";

/** Messages of this thread that it does not show yet. */
export function useOutbox(
  threadId: string,
  state: ThreadState | null,
): OutgoingMessage[] {
  const messages = useSyncExternalStore(outbox.subscribe, () =>
    outbox.list(threadId),
  );
  // Before the screen is drawn, so that nothing appears twice.
  useLayoutEffect(() => {
    if (state) outbox.settle(threadId, state);
  }, [threadId, state, messages]);
  return messages;
}
