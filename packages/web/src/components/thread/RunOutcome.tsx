import { Link } from "react-router-dom";
import { threadsApi } from "../../api/threads";
import type { Run } from "../../contract";
import { useAction } from "../../hooks/useAction";
import { outcomeOf } from "../../transforms/threadTimeline";
import { Outcome } from "../Outcome";
import { Problem } from "../ui/Problem";

interface Props {
  threadId: string;
  run: Run;
  /** Name of the agent. */
  name: string;
  /** False when the human has asked again already, or the agent has left. */
  canRetry: boolean;
  /** Address of the page where the human is alone with the agent. */
  ownChat?: string;
}

/** Says how a turn ended when it did not simply end with an answer. */
export function RunOutcome({ threadId, run, name, canRetry, ownChat }: Props) {
  const { problem, busy, run: act } = useAction();
  const outcome = outcomeOf(run, name);
  if (!outcome && !run.notice) return null;

  return (
    <Outcome
      hasFailed={!!run.error}
      text={outcome}
      actions={
        canRetry &&
        run.status !== "completed" && (
          <>
            {run.error?.code === "session_busy" && ownChat && (
              <Link className="btn small" to={ownChat}>
                Open its own chat
              </Link>
            )}
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() =>
                void act(() => threadsApi.retryRun(threadId, run.id))
              }
            >
              Ask again
            </button>
          </>
        )
      }
    >
      {run.notice && <span>{run.notice}</span>}
      {problem && <Problem>{problem}</Problem>}
    </Outcome>
  );
}
