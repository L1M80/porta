import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { threadsApi } from "../../api/threads";
import type {
  Participant,
  Run,
  RunActivity,
  ThreadApproval,
} from "../../contract";
import { useAction } from "../../hooks/useAction";
import { renderMarkdown } from "../../utils/markdown";
import { ApprovalCard } from "../ApprovalCard";
import { MarkdownContent } from "../MarkdownContent";
import { ActivityList } from "./ActivityList";
import { AuthorLabel } from "./AuthorLabel";

/** Steps to show before the reader asks for all of them. */
const PREVIEW_STEPS = 3;

const STATUS: Partial<Record<Run["status"], string>> = {
  queued: "answers this next",
  running: "is working",
  waiting: "needs your answer",
};

interface Props {
  threadId: string;
  run: Run;
  participant: Participant;
  /** Name of the agent's machine, unless it is the one of the server. */
  machine?: string;
  activity?: RunActivity[];
  approvals: ThreadApproval[];
  /** What the agent has written so far. */
  draft?: string;
  /** Address of the page where the human is alone with the agent. */
  ownChat?: string;
}

/** An agent at work: what it does, what it writes and what it asks. */
export function LiveRun({
  threadId,
  run,
  participant,
  machine,
  activity = [],
  approvals,
  draft = "",
  ownChat,
}: Props) {
  const [showAll, setShowAll] = useState(false);
  const [stopping, setStopping] = useState(false);
  const { problem, run: act } = useAction();
  const html = useMemo(
    () => (draft ? renderMarkdown(draft, machine) : ""),
    [draft, machine],
  );
  const pending = approvals.filter(({ status }) => status === "pending");
  const hidden = showAll ? 0 : Math.max(0, activity.length - PREVIEW_STEPS);

  // It can have been stopped on another device.
  const isStopping = stopping || (!!run.stopRequestedAt && !problem);
  const isWaiting = run.hint !== undefined && !run.nativeTurnId;
  const status = isWaiting ? "is waiting" : STATUS[run.status];

  const stop = async () => {
    setStopping(true);
    setStopping(await act(() => threadsApi.cancelRun(threadId, run.id)));
  };

  return (
    <section
      className="message assistant thread-message"
      aria-label={`${participant.name} ${status}`}
    >
      <header className="thread-message-header">
        <AuthorLabel participant={participant} />
        <span>{isStopping ? "is stopping" : status}</span>
        {run.automatic && <span>automatic turn</span>}
        {!isStopping && (
          <button
            type="button"
            className="thread-btn thread-stop-btn"
            onClick={() => void stop()}
          >
            Stop
          </button>
        )}
      </header>
      {problem && <div role="alert">{problem}</div>}
      {run.hint && (
        <div className="run-outcome">
          <div className="run-outcome-text">{run.hint}</div>
          {isWaiting && ownChat && (
            <Link className="thread-btn" to={ownChat}>
              Open its own chat
            </Link>
          )}
        </div>
      )}
      {hidden > 0 && (
        <button
          type="button"
          className="run-details-toggle"
          onClick={() => setShowAll(true)}
        >
          Show {hidden} earlier {hidden === 1 ? "step" : "steps"}
        </button>
      )}
      {activity.length > 0 && (
        <ActivityList
          activity={activity.slice(hidden)}
          approvals={[]}
          machine={machine}
        />
      )}
      {draft && (
        <div className="chat-block message-body">
          <MarkdownContent html={html} />
        </div>
      )}
      {pending.map(({ id, request }) => (
        <ApprovalCard
          key={id}
          request={request}
          waiting
          onRespond={async (response) => {
            await threadsApi.respond(threadId, id, response);
          }}
        />
      ))}
      {!draft && pending.length === 0 && (
        <div className="message-body thread-typing">
          <div className="typing-indicator">
            <span />
            <span />
            <span />
          </div>
        </div>
      )}
    </section>
  );
}
