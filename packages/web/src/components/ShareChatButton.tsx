import { useState } from "react";
import { chatOutbox } from "../api/outboxes";
import { threadsApi } from "../api/threads";
import type { EnvironmentInfo, ThreadSummary } from "../contract";
import { useAction } from "../hooks/useAction";
import { useIsMounted } from "../hooks/useIsMounted";
import { useOutbox } from "../hooks/useOutbox";
import { LOCAL_ANTIGRAVITY } from "../utils/agents";
import { IconPlus } from "./Icons";
import { MoreAgentsHint } from "./MoreAgentsHint";
import { Dialog } from "./ui/Dialog";
import { Problem } from "./ui/Problem";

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
        className="btn small"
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
  // It would stay behind in this chat, where nobody looks any more.
  const hasUnsent = useOutbox(chatOutbox, conversationId).some(
    ({ problem }) => problem,
  );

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
      <p className="hint">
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
      {hasUnsent && (
        <p>
          A message in this chat was not sent. Send it again or discard it
          first.
        </p>
      )}
      {problem && <Problem>{problem}</Problem>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={busy || isRunning || hasUnsent}
          onClick={share}
        >
          Create thread
        </button>
      </div>
    </Dialog>
  );
}
