import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { threadsApi } from "../../api/threads";
import type {
  EnvironmentInfo,
  Participant,
  Thread,
  UpdateParticipantRequest,
} from "../../contract";
import { useAction } from "../../hooks/useAction";
import { activeAgents } from "../../transforms/threadTimeline";
import { findAgent, whyUnavailable } from "../../utils/agents";
import { ownChatUrl } from "../../utils/threadUrl";
import { AccessSelect } from "../AccessSelect";
import { Dialog } from "../Dialog";
import { AuthorLabel } from "./AuthorLabel";

interface Props {
  thread: Thread;
  environments: EnvironmentInfo[];
  onInvite: () => void;
  onDeleted: () => void;
  onClose: () => void;
}

/** Name, participants and end of a thread. */
export function ThreadDetails({
  thread,
  environments,
  onInvite,
  onDeleted,
  onClose,
}: Props) {
  const [title, setTitle] = useState(thread.title);
  const [deleting, setDeleting] = useState(false);
  const { problem, busy, run } = useAction();

  const rename = (event: FormEvent) => {
    event.preventDefault();
    void run(() => threadsApi.rename(thread.id, title));
  };
  const remove = async () => {
    if (await run(() => threadsApi.remove(thread.id))) onDeleted();
  };

  return (
    <Dialog title="Thread" onClose={onClose}>
      <form className="dialog-form" onSubmit={rename}>
        <div className="field">
          <label htmlFor="thread-title">Title</label>
          <div className="field-row">
            <input
              id="thread-title"
              type="text"
              className="text-field"
              maxLength={200}
              value={title}
              onChange={({ target }) => setTitle(target.value)}
            />
            <button
              type="submit"
              className="thread-btn"
              disabled={busy || !title.trim() || title === thread.title}
            >
              Rename
            </button>
          </div>
        </div>
      </form>
      <div className="field">
        <span>Agents</span>
        {activeAgents(thread.participants).map((participant) => (
          <AgentSettings
            key={participant.id}
            thread={thread}
            participant={participant}
            environments={environments}
          />
        ))}
        <button type="button" className="thread-btn" onClick={onInvite}>
          Invite an agent
        </button>
      </div>
      {problem && <div role="alert">{problem}</div>}
      <div className="dialog-actions">
        {deleting ? (
          <>
            <span className="thread-hint">
              The messages in this thread will be gone. The agents keep their
              own sessions.
            </span>
            <button
              type="button"
              className="thread-btn"
              onClick={() => setDeleting(false)}
            >
              Keep
            </button>
            <button
              type="button"
              className="thread-btn danger"
              disabled={busy}
              onClick={() => void remove()}
            >
              Delete
            </button>
          </>
        ) : (
          <button
            type="button"
            className="thread-btn danger"
            onClick={() => setDeleting(true)}
          >
            Delete thread
          </button>
        )}
      </div>
    </Dialog>
  );
}

interface AgentSettingsProps {
  thread: Thread;
  participant: Participant;
  environments: EnvironmentInfo[];
}

function AgentSettings({
  thread,
  participant,
  environments,
}: AgentSettingsProps) {
  const { id: threadId } = thread;
  const { access, cwd, model = "" } = participant.agent!;
  const [modelText, setModelText] = useState(model);
  const nextModel = modelText.trim();
  const { problem, busy, run } = useAction();
  const found = findAgent(environments, participant.agent!);
  const unavailable = whyUnavailable(environments, participant.agent!);
  const ownChat = ownChatUrl(thread, participant.agent!);

  const update = (change: UpdateParticipantRequest) =>
    void run(() =>
      threadsApi.updateParticipant(threadId, participant.id, change),
    );

  return (
    <div className="agent-settings">
      <div className="field-row">
        <AuthorLabel participant={participant} />
        <code className="thread-hint">@{participant.handle}</code>
        <button
          type="button"
          className="thread-btn danger"
          disabled={busy}
          onClick={() =>
            void run(() =>
              threadsApi.removeParticipant(threadId, participant.id),
            )
          }
        >
          Remove
        </button>
      </div>
      <div className="thread-hint">
        {[found?.environment.name, cwd].filter(Boolean).join(" · ")}
      </div>
      {unavailable && <div className="thread-hint">{unavailable}</div>}
      {ownChat && (
        <Link className="thread-btn" to={ownChat}>
          Open its own chat
        </Link>
      )}
      <div className="field-row">
        <AccessSelect
          agent={found?.agent}
          value={access}
          onChange={(access) => update({ access })}
        />
      </div>
      <form
        className="field-row"
        onSubmit={(event) => {
          event.preventDefault();
          update({ model: nextModel || null });
        }}
      >
        <input
          type="text"
          className="text-field"
          aria-label={`Model of ${participant.name}`}
          placeholder="Default model"
          spellCheck={false}
          autoCapitalize="off"
          value={modelText}
          onChange={({ target }) => setModelText(target.value)}
        />
        <button
          type="submit"
          className="thread-btn"
          disabled={busy || nextModel === model}
        >
          Save
        </button>
      </form>
      {problem && <div role="alert">{problem}</div>}
    </div>
  );
}
