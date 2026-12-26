import { Link } from "react-router-dom";
import { threadsApi } from "../../api/threads";
import type { Run } from "../../contract";
import { useAction } from "../../hooks/useAction";
import { outcomeOf } from "../../transforms/threadTimeline";
import { IconAlertTriangle } from "../Icons";

interface Props {
  threadId: string;
  run: Run;
  /** Name of the agent. */
  name: string;
  /** False when the human has asked again already, or the agent has left. */
  canRetry: boolean;
  /** The agent can go on in a copy of its session. */
  canCopy: boolean;
  /** Address of the page where the human is alone with the agent. */
  ownChat?: string;
}

/** Says how a turn ended when it did not simply end with an answer. */
export function RunOutcome({
  threadId,
  run,
  name,
  canRetry,
  canCopy,
  ownChat,
}: Props) {
  const { problem, busy, run: act } = useAction();
  const outcome = outcomeOf(run, name);
  if (!outcome && !run.notice) return null;
  const isBusyElsewhere = run.error?.code === "session_busy";

  const retry = (copy: boolean) =>
    void act(() => threadsApi.retryRun(threadId, run.id, copy));

  return (
    <div className={`run-outcome ${run.error ? "failed" : ""}`}>
      {outcome && (
        <div className="run-outcome-text">
          {run.error && <IconAlertTriangle size={13} />}
          <span>{outcome}</span>
        </div>
      )}
      {run.notice && <div className="run-outcome-text">{run.notice}</div>}
      {problem && <div role="alert">{problem}</div>}
      {canRetry && run.status !== "completed" && (
        <div className="run-outcome-actions">
          {isBusyElsewhere && ownChat && (
            <Link className="thread-btn" to={ownChat}>
              Open its own chat
            </Link>
          )}
          {isBusyElsewhere && canCopy && (
            <button
              type="button"
              className="thread-btn"
              disabled={busy}
              onClick={() => retry(true)}
            >
              Continue in a copy
            </button>
          )}
          <button
            type="button"
            className="thread-btn"
            disabled={busy}
            onClick={() => retry(false)}
          >
            Ask again
          </button>
        </div>
      )}
    </div>
  );
}
