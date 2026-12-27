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
import { AgentName } from "../ui/AgentName";
import { ConfirmDialog, Dialog } from "../ui/Dialog";
import { Field, TextField } from "../ui/Field";
import { Problem } from "../ui/Problem";

interface Props {
  thread: Thread;
  environments: EnvironmentInfo[];
  onInvite: () => void;
  /** Asks first. */
  onDelete: () => void;
  onClose: () => void;
}

/** Name, participants and end of a thread. */
export function ThreadDetails({
  thread,
  environments,
  onInvite,
  onDelete,
  onClose,
}: Props) {
  const [title, setTitle] = useState(thread.title);
  const { problem, busy, run } = useAction();

  const rename = (event: FormEvent) => {
    event.preventDefault();
    void run(() => threadsApi.rename(thread.id, title));
  };

  return (
    <Dialog title="Thread" onClose={onClose}>
      <form className="dialog-form" onSubmit={rename}>
        <Field label="Title">
          <div className="field-row">
            <TextField
              label="Title"
              maxLength={200}
              value={title}
              onChange={({ target }) => setTitle(target.value)}
            />
            <button
              type="submit"
              className="btn"
              disabled={busy || !title.trim() || title === thread.title}
            >
              Rename
            </button>
          </div>
        </Field>
      </form>
      <Field label="Agents">
        {activeAgents(thread.participants).map((participant) => (
          <AgentSettings
            key={participant.id}
            thread={thread}
            participant={participant}
            environments={environments}
          />
        ))}
        <button type="button" className="btn" onClick={onInvite}>
          Invite an agent
        </button>
      </Field>
      {problem && <Problem>{problem}</Problem>}
      <div className="dialog-actions">
        <button type="button" className="btn danger" onClick={onDelete}>
          Delete thread
        </button>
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
  const [removing, setRemoving] = useState(false);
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
        <AgentName
          name={participant.name}
          adapterId={participant.agent!.adapterId}
        />
        <code className="hint">@{participant.handle}</code>
        <button
          type="button"
          className="btn small danger"
          onClick={() => setRemoving(true)}
        >
          Remove
        </button>
      </div>
      <div className="hint">
        {[found?.environment.name, cwd].filter(Boolean).join(" · ")}
      </div>
      {unavailable && <div className="hint">{unavailable}</div>}
      {ownChat && (
        <Link className="btn small" to={ownChat}>
          Open its own chat
        </Link>
      )}
      <AccessSelect
        agent={found?.agent}
        value={access}
        onChange={(access) => update({ access })}
      />
      <form
        className="field-row"
        onSubmit={(event) => {
          event.preventDefault();
          update({ model: nextModel || null });
        }}
      >
        <TextField
          label={`Model of ${participant.name}`}
          placeholder="Default model"
          spellCheck={false}
          autoCapitalize="off"
          value={modelText}
          onChange={({ target }) => setModelText(target.value)}
        />
        <button
          type="submit"
          className="btn"
          disabled={busy || nextModel === model}
        >
          Save
        </button>
      </form>
      {problem && <Problem>{problem}</Problem>}
      {removing && (
        <ConfirmDialog
          question={`Remove ${participant.name} from this thread?`}
          action="Remove"
          onConfirm={() =>
            threadsApi.removeParticipant(threadId, participant.id)
          }
          onClose={() => setRemoving(false)}
        >
          If it is at work here, it stops. Its session stays, and you can invite
          it again.
        </ConfirmDialog>
      )}
    </div>
  );
}
