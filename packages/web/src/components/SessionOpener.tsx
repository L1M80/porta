import { useEffect, useState } from "react";
import { threadsApi } from "../api/threads";
import type { SessionRef, ThreadSummary } from "../contract";
import { useAction } from "../hooks/useAction";
import { IconAlertTriangle } from "./Icons";

interface Props {
  session: SessionRef;
  onOpened: (thread: ThreadSummary) => void;
}

/** Opens an agent's own session as a thread. A session always has just one. */
export function SessionOpener({ session, onOpened }: Props) {
  const { problem, run } = useAction();
  const [attempt, setAttempt] = useState(1);
  const { environmentId, adapterId, nativeSessionId } = session;

  useEffect(() => {
    let isCurrent = true;
    void run(async () => {
      const { thread } = await threadsApi.create({
        agents: [{ environmentId, adapterId, nativeSessionId }],
      });
      if (isCurrent) onOpened(thread);
    });
    return () => {
      isCurrent = false;
    };
  }, [environmentId, adapterId, nativeSessionId, onOpened, run, attempt]);

  return (
    <div className="chat-area">
      <div className="chat-empty" role={problem ? "alert" : undefined}>
        {problem ? (
          <>
            <IconAlertTriangle size={48} />
            <div className="chat-empty-text chat-problem-text">{problem}</div>
            <button
              type="button"
              className="thread-btn"
              onClick={() => setAttempt(attempt + 1)}
            >
              Try again
            </button>
          </>
        ) : (
          <div className="loading-spinner" />
        )}
      </div>
    </div>
  );
}
