import { useCallback, useState } from "react";
import { describeError } from "../utils/describeError";

interface UseActionResult {
  /** Why the last attempt failed. */
  problem?: string;
  busy: boolean;
  /** Resolves to false when the work failed. */
  run: (work: () => Promise<unknown>) => Promise<boolean>;
}

/** Does what the human asked for, and keeps the reason when it fails. */
export function useAction(): UseActionResult {
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  const run = useCallback(async (work: () => Promise<unknown>) => {
    setProblem(undefined);
    setBusy(true);
    try {
      await work();
      return true;
    } catch (err) {
      setProblem(describeError(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  return { problem, busy, run };
}
