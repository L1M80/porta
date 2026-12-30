import { useEffect, useState } from "react";
import { threadsApi } from "../api/threads";
import type { Run, RunActivity } from "../contract";
import { isUnfinished } from "../transforms/threadState";
import { describeError } from "../utils/describeError";

interface Loaded {
  activity?: RunActivity[];
  /** Why it could not be loaded. */
  problem?: string;
}

interface UseRunActivityResult extends Loaded {
  /** Nothing is there yet, but it is on its way. */
  isLoading: boolean;
  retry: () => void;
}

/**
 * The steps of the run that the human looks at. A thread only comes with those
 * of agents at work. The others are loaded here, once for each run.
 *
 * @param known What the thread has. When a run ends, that stays until the rest
 *   is there: this page can have missed the last steps.
 */
export function useRunActivity(
  threadId: string,
  run: Run | undefined,
  known: RunActivity[] | undefined,
): UseRunActivityResult {
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const runId = run?.id;
  // A run that Porta has lost track of can still get more steps, and an end.
  const version =
    run?.steps && !isUnfinished(run)
      ? `${run.id} ${run.status} ${run.steps}`
      : undefined;
  const isMissing = version !== undefined && !loaded[version];

  useEffect(() => {
    if (!runId || !version || !isMissing) return;
    const load = async (): Promise<Loaded> => {
      try {
        return await threadsApi.runActivity(threadId, runId);
      } catch (err) {
        return { problem: describeError(err) };
      }
    };
    void load().then((result) =>
      setLoaded((others) => ({ ...others, [version]: result })),
    );
  }, [threadId, runId, version, isMissing]);

  const { activity = known, problem } = (version && loaded[version]) || {};
  return {
    activity,
    problem,
    isLoading: isMissing && !known,
    retry: () =>
      setLoaded((all) =>
        Object.fromEntries(
          Object.entries(all).filter(([key]) => key !== version),
        ),
      ),
  };
}
