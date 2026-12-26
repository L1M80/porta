import { useState } from "react";
import type { ApprovalResponse } from "../contract";
import { describeError } from "../utils/describeError";

export type RespondHandler = (response: ApprovalResponse) => Promise<void>;

/** Sends one answer to a request. After a failure the reader can try again. */
export function useApprovalResponse(onRespond: RespondHandler) {
  const [responded, setResponded] = useState(false);
  const [error, setError] = useState<string>();

  const respond = async (response: ApprovalResponse) => {
    if (responded) return;
    setResponded(true);
    setError(undefined);
    try {
      await onRespond(response);
    } catch (err) {
      setResponded(false);
      setError(`Could not send your answer. ${describeError(err)}`);
    }
  };

  return { responded, error, respond };
}
