import { Link } from "react-router-dom";
import { threadsApi } from "../../api/threads";
import type { Run } from "../../contract";
import { useAction } from "../../hooks/useAction";
import { outcomeOf } from "../../transforms/threadTimeline";
import { IconAlertTriangle } from "../Icons";
import { InfoCard } from "../StepCard";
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
    <>
      <InfoCard
        icon={run.error && IconAlertTriangle}
        hasFailed={!!run.error}
        actions={
          canRetry &&
          run.status !== "completed" && (
            <>
              {run.error?.code === "session_busy" && ownChat && (
                <Link className="main-header-btn" to={ownChat}>
                  Open its own chat
                </Link>
              )}
              <button
                type="button"
                className="main-header-btn"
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
        {[outcome, run.notice].filter(Boolean).join(" ")}
      </InfoCard>
      {problem && <Problem>{problem}</Problem>}
    </>
  );
}
