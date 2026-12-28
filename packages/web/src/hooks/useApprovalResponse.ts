import {
  createContext,
  useContext,
  useId,
  useState,
  type RefObject,
} from "react";
import type { ApprovalResponse } from "../contract";
import { describeError } from "../utils/describeError";

export type RespondHandler = (response: ApprovalResponse) => Promise<void>;

/** All requests in the same timeline can move under the same finger. */
interface Answer {
  card: string;
  at: number;
}
export const LastAnswer = createContext<RefObject<Answer | null> | null>(null);
const DOUBLE_TAP_MS = 500;

/** The agent goes on much sooner than this, unless the answer had no effect. */
const NO_EFFECT_MS = 10_000;

/** Sends one answer to a request. After a failure the reader can try again. */
export function useApprovalResponse(onRespond?: RespondHandler) {
  const lastRef = useContext(LastAnswer);
  const card = useId();
  const [hasResponded, setResponded] = useState(false);
  const [error, setError] = useState<string>();

  const respond = async (response: ApprovalResponse) => {
    if (hasResponded) return;
    const at = performance.now();
    // Native request IDs can be the same for two different agents.
    const previous = lastRef?.current;
    if (previous && previous.card !== card && at - previous.at < DOUBLE_TAP_MS)
      return;
    if (lastRef) lastRef.current = { card, at };
    setResponded(true);
    setError(undefined);
    try {
      await onRespond?.(response);
      setTimeout(() => setResponded(false), NO_EFFECT_MS);
    } catch (err) {
      setResponded(false);
      setError(`Could not send the response. ${describeError(err)}`);
    }
  };

  return { hasResponded, error, respond };
}
