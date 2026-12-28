import { useEffect, useState } from "react";
import { threadsApi } from "../api/threads";
import type { SessionRef, ThreadSummary } from "../contract";
import { useAction } from "../hooks/useAction";
import type { AgentDirectory } from "../hooks/useAgentDirectory";
import { agentLabel, sessionKey } from "../utils/agents";
import { PageHeader } from "./PageHeader";
import { PageState } from "./ui/PageState";

interface Props {
  session: SessionRef;
  directory: AgentDirectory;
  onMenuToggle: () => void;
  onOpened: (thread: ThreadSummary) => void;
}

/** Opens an agent's own session as a thread. A session always has just one. */
export function SessionOpener({
  session,
  directory,
  onMenuToggle,
  onOpened,
}: Props) {
  const { problem, run } = useAction();
  const [attempt, setAttempt] = useState(1);
  const { environmentId, adapterId, nativeSessionId } = session;
  const listed = directory.sessions.find(
    (one) => sessionKey(one) === sessionKey(session),
  );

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
    <>
      <PageHeader
        title={listed?.title ?? "Session"}
        agents={[
          {
            id: "self",
            name: agentLabel(directory.environments, session),
            adapterId,
          },
        ]}
        project={listed?.project?.name}
        onMenuToggle={onMenuToggle}
      />
      <PageState kind={problem ? "problem" : "loading"} text={problem}>
        {problem && (
          <button
            type="button"
            className="main-header-btn"
            onClick={() => setAttempt(attempt + 1)}
          >
            Try again
          </button>
        )}
      </PageState>
    </>
  );
}
