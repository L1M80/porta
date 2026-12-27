import { useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  Outbox,
  OutgoingMessage,
  OutgoingRequest,
} from "../api/outbox";

/** Messages of this chat that it does not show yet. */
export function useOutbox<R extends OutgoingRequest, A>(
  outbox: Outbox<R, A>,
  chatId: string,
  /** Tells what the chat shows by now. Keep it as long as the chat is the same. */
  hasArrived?: (message: OutgoingMessage<R, A>) => boolean,
): OutgoingMessage<R, A>[] {
  const messages = useSyncExternalStore(outbox.subscribe, () =>
    outbox.list(chatId),
  );
  useEffect(() => {
    if (hasArrived) outbox.settle(chatId, hasArrived);
  }, [outbox, chatId, hasArrived, messages]);
  return useMemo(
    () => messages.filter((message) => !hasArrived?.(message)),
    [messages, hasArrived],
  );
}
