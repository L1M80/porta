import { useEffect, useState, type FormEvent } from "react";
import { turnAccess } from "../../../../proxy/src/access-options.js";
import { quoteResult } from "../../../../proxy/src/artifacts.js";
import { threadsApi } from "../../api/threads";
import type {
  AgentInfo,
  EnvironmentInfo,
  ParticipantAgent,
  WorkTask,
} from "../../contract";
import { useAction } from "../../hooks/useAction";
import {
  refOf,
  type BoardTask,
  type TaskRole,
} from "../../transforms/taskBoard";
import type { ThreadState } from "../../transforms/threadState";
import { accessChoices, findAgent, whyUnavailable } from "../../utils/agents";
import { newId } from "../../utils/newId";
import { IconLock } from "../Icons";
import { AgentName } from "../ui/AgentName";
import { Field } from "../ui/Field";
import { Problem } from "../ui/Problem";
import { TaskChanged } from "./TaskChanged";
import { TaskHeading } from "./TaskHeading";
import { TaskResults } from "./Results";

interface Props {
  state: ThreadState;
  /** The task as it is now. */
  task: BoardTask;
  role: TaskRole;
  environments: EnvironmentInfo[];
  onClose: () => void;
}

/** Sent again as it is, it keeps its ID. Another text is another message. */
const newMessage = (text: string) => ({ text, clientMessageId: newId() });

const textOf = ({ title, description }: WorkTask): string =>
  [title, description].filter(Boolean).join("\n\n");

/** What the agent may do in this role, in its own words if Porta has them. */
function accessIn(
  role: TaskRole,
  agent: ParticipantAgent,
  info?: AgentInfo,
): string {
  if (info?.capabilities.accessLevels.length === 0)
    return `As set in ${info.name}`;
  // Its machine is away. It still had this level when the human chose it.
  const levels = info
    ? accessChoices(info)
    : [{ level: agent.access, name: agent.access, description: "" }];
  const access = turnAccess(agent, levels, { role, direct: true });
  return levels.find(({ level }) => level === access)?.name ?? access;
}

/** The message that gives a task to an agent. Only the human sends it. */
export function TaskDraft({ state, task, role, environments, onClose }: Props) {
  const { thread, messages } = state;
  /** The version that the human has in front of them. */
  const [seen, setSeen] = useState(task);
  const [message, setMessage] = useState(() => newMessage(textOf(task)));
  const { problem, busy, run } = useAction();

  const isDriver = role === "driver";
  const recipientId = isDriver ? seen.driverId : seen.reviewerId;
  const recipient = thread.participants.find(({ id }) => id === recipientId);
  const agent = recipient?.agent;
  const isOutdated = !busy && (task.isHeld || task.revision !== seen.revision);

  // The thread can have the message although the answer has got lost.
  const hasArrived = messages.some(
    ({ clientMessageId }) => clientMessageId === message.clientMessageId,
  );
  useEffect(() => {
    if (hasArrived) onClose();
  }, [hasArrived, onClose]);

  const goOnWith = (text: string) =>
    void run(async () => {
      if (text !== message.text) setMessage(newMessage(text));
      setSeen(task);
    });

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!recipientId) return;
    const isSent = await run(() =>
      threadsApi.startTask(thread.id, {
        ...refOf(seen),
        role,
        participantId: recipientId,
        ...message,
      }),
    );
    if (isSent) onClose();
  };

  const unavailable = agent && whyUnavailable(environments, agent);
  return (
    <form className="task-form" onSubmit={(event) => void send(event)}>
      <TaskHeading>
        {isDriver ? "Start" : "Review"} {seen.id}
      </TaskHeading>
      <div className="task-recipient">
        {recipient && (
          <AgentName
            name={recipient.name}
            adapterId={agent?.adapterId}
            state={recipient.leftAt && "has left"}
          />
        )}
        <span>{isDriver ? "Driver" : "Reviewer"}</span>
        <span title="Access">
          <IconLock size={12} />{" "}
          {!agent
            ? "…"
            : accessIn(role, agent, findAgent(environments, agent)?.agent)}
        </span>
      </div>
      {unavailable && <p className="hint">{unavailable}</p>}
      <Field label="Message">
        <textarea
          className="text-field"
          aria-label="Message"
          rows={8}
          readOnly={busy}
          value={message.text}
          onChange={({ target }) => setMessage(newMessage(target.value))}
        />
      </Field>
      <TaskResults
        state={state}
        task={seen}
        busy={busy}
        onInsert={(id) =>
          void run(async () => {
            const { text } = await threadsApi.artifact(thread.id, id);
            setMessage(
              newMessage(
                [message.text, quoteResult(text)].filter(Boolean).join("\n\n"),
              ),
            );
          })
        }
      />
      {isOutdated ? (
        <TaskChanged
          seen={seen}
          task={task}
          onLoadLatest={() => goOnWith(textOf(task))}
          onKeepMine={() => goOnWith(message.text)}
        />
      ) : (
        problem && <Problem>{problem}</Problem>
      )}
      <div className="modal-actions">
        <button
          type="button"
          className="modal-btn modal-btn-secondary"
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="modal-btn modal-btn-primary"
          disabled={
            busy ||
            isOutdated ||
            !recipient ||
            !!recipient.leftAt ||
            !message.text.trim()
          }
        >
          Send{recipient && ` to ${recipient.name}`}
        </button>
      </div>
    </form>
  );
}
