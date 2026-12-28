import { useState } from "react";
import type { ApprovalResponse } from "../contract";
import { describeError } from "../utils/describeError";

export type RespondHandler = (response: ApprovalResponse) => Promise<void>;

/** The agent goes on much sooner than this, unless the answer had no effect. */
const NO_EFFECT_MS = 10_000;

/** Sends one answer to a request. After a failure the reader can try again. */
export function useApprovalResponse(onRespond?: RespondHandler) {
  const [hasResponded, setResponded] = useState(false);
  const [error, setError] = useState<string>();

  const respond = async (response: ApprovalResponse) => {
    if (hasResponded) return;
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
