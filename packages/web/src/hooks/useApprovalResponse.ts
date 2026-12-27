import { useState } from "react";
import type { ApprovalResponse } from "../contract";
import { describeError } from "../utils/describeError";

export type RespondHandler = (response: ApprovalResponse) => Promise<void>;

/** Long enough for the second tap of a double tap. */
const DOUBLE_TAP_MS = 500;
/** The agent goes on much sooner than this, unless the answer had no effect. */
const NO_EFFECT_MS = 10_000;

/** The last answer that the reader has given to any request. */
let last = { requestId: "", at: -Infinity };

/** Sends one answer to a request. After a failure the reader can try again. */
export function useApprovalResponse(
  requestId: string,
  onRespond?: RespondHandler,
) {
  /** What the reader has answered, in words. */
  const [said, setSaid] = useState<string>();
  const [error, setError] = useState<string>();

  const respond = async (response: ApprovalResponse, inWords: string) => {
    const now = performance.now();
    // The next request comes to the place of the last one, under the finger.
    const isSecondTap =
      last.requestId !== requestId && now - last.at < DOUBLE_TAP_MS;
    if (said || isSecondTap) return;
    last = { requestId, at: now };
    setSaid(inWords);
    setError(undefined);
    try {
      await onRespond?.(response);
      setTimeout(() => setSaid(undefined), NO_EFFECT_MS);
    } catch (err) {
      setSaid(undefined);
      setError(`Could not send your answer. ${describeError(err)}`);
    }
  };

  return { said, error, respond };
}
