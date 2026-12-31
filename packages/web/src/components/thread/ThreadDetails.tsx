import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  driverOf,
  roleOf,
  turnAccess,
} from "../../../../proxy/src/access-options.js";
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
import { IconPlus } from "../Icons";
import { AgentModelSelect } from "../ModelSelect";
import { AgentName } from "../ui/AgentName";
import { ConfirmDialog, Dialog } from "../ui/Dialog";
import { Choice, Field, TextField } from "../ui/Field";
import { Select } from "../ui/Select";
import { Problem } from "../ui/Problem";

interface Props {
  thread: Thread;
  environments: EnvironmentInfo[];
  accessChange?: ReturnType<typeof useAction>;
  onInvite: () => void;
  /** Asks first. */
  onDelete: () => void;
  onClose: () => void;
}

/** Name, participants and end of a thread. */
export function ThreadDetails({
  thread,
  environments,
  accessChange,
  onInvite,
  onDelete,
  onClose,
}: Props) {
  const [title, setTitle] = useState(thread.title);
  const { problem, busy, run } = useAction();
  const agents = activeAgents(thread.participants);
  const driver = driverOf(agents);

  const rename = (event: FormEvent) => {
    event.preventDefault();
    void run(() => threadsApi.rename(thread.id, title));
  };

  return (
    <Dialog title="Thread" isForm onClose={onClose}>
      <form onSubmit={rename}>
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
              className="main-header-btn"
              disabled={busy || !title.trim() || title === thread.title}
            >
              Rename
            </button>
          </div>
        </Field>
      </form>
      {(agents.length > 1 || driver) && (
        <Field label="Work assignment">
          <Select
            label="Driver"
            value={driver?.id ?? ""}
            disabled={busy}
            options={[
              { value: "", label: "No Driver", note: "Independent agents" },
              ...agents.map(({ id, name, handle }) => ({
                value: id,
                label: name,
                note: `@${handle}`,
              })),
            ]}
            onChange={(value) => {
              const id = value || driver?.id;
              if (id)
                void run(() =>
                  threadsApi.updateParticipant(thread.id, id, {
                    driver: !!value,
                  }),
                );
            }}
          />
          <span className="hint">
            Only the Driver should make changes. Others review, even when you
            ask Everyone. Change assignments between turns.
          </span>
        </Field>
      )}
      <Field label="Agents">
        {agents.map((participant) => (
          <AgentSettings
            key={participant.id}
            thread={thread}
            participant={participant}
            environments={environments}
            accessChange={accessChange}
          />
        ))}
        <button type="button" className="main-header-btn" onClick={onInvite}>
          <IconPlus size={12} /> Invite
        </button>
      </Field>
      {problem && <Problem>{problem}</Problem>}
      {accessChange?.problem && <Problem>{accessChange.problem}</Problem>}
      <div className="modal-actions">
        <button
          type="button"
          className="modal-btn modal-btn-secondary"
          onClick={onDelete}
        >
          Delete thread
        </button>
        <button
          type="button"
          className="modal-btn modal-btn-primary"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </Dialog>
  );
}

interface AgentSettingsProps {
  thread: Thread;
  participant: Participant;
  environments: EnvironmentInfo[];
  accessChange?: Props["accessChange"];
}

function AgentSettings({
  thread,
  participant,
  environments,
  accessChange,
}: AgentSettingsProps) {
  const { id: threadId } = thread;
  const { access, cwd, joinedAfterTurn, model, effort } = participant.agent!;
  const [removing, setRemoving] = useState(false);
  const [delegating, setDelegating] = useState(false);
  const { problem, run, busy } = useAction();
  const driver = driverOf(thread.participants);
  const role = roleOf(participant.id, driver);
  const reviewer = role === "reviewer";
  const delegated = !!participant.agent?.fullAccessInDiscussion;
  const found = findAgent(environments, participant.agent!);
  const levels = found?.agent.capabilities.accessLevels;
  const effective = turnAccess(participant.agent!, levels, { role });
  const reviewLevel = levels?.find(({ level }) => level === effective);
  const unavailable = whyUnavailable(environments, participant.agent!);
  const ownChat = ownChatUrl(thread, participant.agent!);

  const update = (change: UpdateParticipantRequest, act = run) =>
    void act(() =>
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
        {driver && <strong>{reviewer ? "Reviewer" : "Driver"}</strong>}
        <button
          type="button"
          className="main-header-btn"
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
        <Link className="main-header-btn" to={ownChat}>
          Open its own chat
        </Link>
      )}
      <div className="field-row">
        <AgentModelSelect
          agent={participant.agent!}
          value={model}
          onChange={(model) => update({ model })}
          effort={effort}
          onEffortChange={(level) => update({ effort: level ?? null })}
          isGoingOn={!!joinedAfterTurn}
        />
        <AccessSelect
          agent={found?.agent}
          value={access}
          disabled={accessChange?.busy}
          onChange={(access) => update({ access }, accessChange?.run)}
        />
      </div>
      {reviewer ? (
        <span className="hint">
          {!reviewLevel
            ? "Review only by instruction. This agent controls its own permissions."
            : reviewLevel.level === "auto"
              ? `Review only by instruction. Uses ${reviewLevel.name} for approvals.`
              : `Review only. Uses ${reviewLevel.name} while assigned.`}
        </span>
      ) : (
        access === "full" &&
        (delegated || levels?.some(({ level }) => level === "full")) && (
          <Choice
            type="checkbox"
            checked={delegated}
            disabled={busy}
            onChange={() =>
              delegated
                ? update({ fullAccessInDiscussion: false })
                : setDelegating(true)
            }
          >
            Allow Full access on automatic discussion and goal turns
          </Choice>
        )
      )}
      {delegating && (
        <ConfirmDialog
          question="Delegate Full access?"
          action="Allow Full access"
          onConfirm={() =>
            threadsApi.updateParticipant(threadId, participant.id, {
              fullAccessInDiscussion: true,
            })
          }
          onClose={() => setDelegating(false)}
        >
          {participant.name} can change any file and use the network without
          asking, even when another agent starts the turn. This applies only in
          this thread. Bids stay restricted.
        </ConfirmDialog>
      )}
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
