import { useState } from "react";
import { threadsApi } from "../api/threads";
import type { EnvironmentInfo, ThreadSummary } from "../contract";
import { useAction } from "../hooks/useAction";
import { useIsMounted } from "../hooks/useIsMounted";
import { LOCAL_ANTIGRAVITY } from "../utils/agents";
import { Dialog } from "./Dialog";
import { IconPlus } from "./Icons";
import { MoreAgentsHint } from "./MoreAgentsHint";

interface Props {
  conversationId: string;
  /** Name or ID of the model that the chat uses. */
  model?: string;
  /** Antigravity works or waits for an answer. A thread cannot show that. */
  isRunning: boolean;
  environments: EnvironmentInfo[];
  onShared: (thread: ThreadSummary) => void;
}

/** Turns a chat with Antigravity into a thread that others can join. */
export function ShareChatButton(props: Props) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button
        type="button"
        className="thread-btn"
        onClick={() => setAsking(true)}
      >
        <IconPlus size={12} /> Invite
      </button>
      {asking && <ShareDialog {...props} onClose={() => setAsking(false)} />}
    </>
  );
}

function ShareDialog({
  conversationId,
  model,
  isRunning,
  environments,
  onShared,
  onClose,
}: Props & { onClose: () => void }) {
  const { problem, busy, run } = useAction();
  const isMounted = useIsMounted();

  const share = () =>
    void run(async () => {
      const { thread } = await threadsApi.create({
        agents: [
          { ...LOCAL_ANTIGRAVITY, nativeSessionId: conversationId, model },
        ],
      });
      if (isMounted()) onShared(thread);
    });

  return (
    <Dialog title="Invite another agent to this chat" onClose={onClose}>
      <p>
        Porta makes a shared thread from this chat. Antigravity goes on with the
        same conversation there, and you choose what a new agent gets to read.
      </p>
      <p className="thread-hint">
        Plan mode is not available in a shared thread. If you delete the thread,
        this chat is still here.
      </p>
      <MoreAgentsHint environments={environments} />
      {isRunning && (
        <p>
          Antigravity is still working in this chat. Wait until it is done, or
          stop it.
        </p>
      )}
      {problem && <div role="alert">{problem}</div>}
      <div className="dialog-actions">
        <button type="button" className="thread-btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="thread-btn primary"
          disabled={busy || isRunning}
          onClick={share}
        >
          Create thread
        </button>
      </div>
    </Dialog>
  );
}
