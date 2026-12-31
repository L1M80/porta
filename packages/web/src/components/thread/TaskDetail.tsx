import { useState } from "react";
import { threadsApi } from "../../api/threads";
import type { Participant, Run } from "../../contract";
import { useAction } from "../../hooks/useAction";
import { stateOfRun } from "../../transforms/agentState";
import {
  refOf,
  type BoardTask,
  type TaskRole,
} from "../../transforms/taskBoard";
import { isUnfinished, type ThreadState } from "../../transforms/threadState";
import { outcomeOf } from "../../transforms/threadTimeline";
import { joinNames } from "../../utils/agents";
import { IconChevron, IconChevronLeft } from "../Icons";
import { AgentName } from "../ui/AgentName";
import { ConfirmDialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { Problem } from "../ui/Problem";
import { TaskButton, TaskMark } from "./TaskButton";
import { TaskHeading } from "./TaskHeading";
import { TaskResults } from "./Results";

interface Props {
  state: ThreadState;
  task: BoardTask;
  tasks: BoardTask[];
  onSelect: (id?: string) => void;
  onRun: (id: string) => void;
  /** Opens the message for an agent. It does not send anything. */
  onDraft: (role: TaskRole) => void;
  onEdit: () => void;
  onAddSubtask: () => void;
}

const idsOf = (tasks: BoardTask[]): string =>
  joinNames(tasks.map(({ id }) => id));

/** All about one task, and what the human can do with it. */
export function TaskDetail({
  state,
  task,
  tasks,
  onSelect,
  onRun,
  onDraft,
  onEdit,
  onAddSubtask,
}: Props) {
  const { problem, busy, run: act } = useAction();
  /** The version that the human wants to delete. */
  const [removing, setRemoving] = useState<BoardTask>();
  const { id, done, isHeld, run, paths } = task;
  const { id: threadId, participants, discussion } = state.thread;
  const inGoal =
    task.goalMessageId &&
    task.goalMessageId === discussion?.goalState?.messageId;

  const needs = tasks.filter((one) => task.dependsOn.includes(one.id));
  const subtasks = tasks.filter((one) => one.parentId === id);
  const neededBy = tasks.filter((one) => one.dependsOn.includes(id));
  const partOf = tasks.filter((one) => one.id === task.parentId);
  const isBlocked = task.tone === "blocked";
  const open = tasks.filter(
    (one) => !one.done && (needs.includes(one) || subtasks.includes(one)),
  );
  const users = tasks.filter(
    (one) => subtasks.includes(one) || neededBy.includes(one),
  );
  // What is done, or at work, cannot begin to wait for it again.
  const settled = tasks.filter(
    (one) =>
      (one.done && partOf.includes(one)) ||
      ((one.done || one.isHeld) && neededBy.includes(one)),
  );

  const change = (action: "finish" | "reopen") =>
    void act(() => threadsApi.task(threadId, { action, ...refOf(task) }));

  const button = (label: string, onClick: () => void, reason?: string) => (
    <button
      type="button"
      className="main-header-btn"
      disabled={busy || !!reason}
      title={reason}
      onClick={onClick}
    >
      {label}
    </button>
  );

  const person = (
    role: TaskRole,
    name: string,
    action: string,
    who?: Participant,
  ) => (
    <div className="task-person">
      <span>{name}</span>
      {who ? (
        <AgentName
          name={who.name}
          adapterId={who.agent?.adapterId}
          state={who.leftAt && "has left"}
        />
      ) : (
        <span className="hint">None</span>
      )}
      {who && !who.leftAt && !done && !isHeld && (
        <button
          type="button"
          className="main-header-btn task-go"
          disabled={busy || isBlocked}
          onClick={() => onDraft(role)}
        >
          {action}
        </button>
      )}
    </div>
  );

  const related = (name: string, others: BoardTask[]) =>
    others.length > 0 && (
      <Field label={name}>
        <ul className="task-tree" aria-label={name}>
          {others.map((other) => (
            <li key={other.id}>
              <TaskButton task={other} onClick={() => onSelect(other.id)} />
            </li>
          ))}
        </ul>
      </Field>
    );

  return (
    <div className="task-detail">
      <button type="button" className="text-btn" onClick={() => onSelect()}>
        <IconChevronLeft size={12} /> All tasks
      </button>
      <TaskHeading>
        <span className="task-state" data-tone={task.tone}>
          <TaskMark tone={task.tone} />
          <span className="task-id">{id}</span>{" "}
          <span className="task-label">{task.label}</span>
        </span>{" "}
        {task.title}
      </TaskHeading>
      {inGoal && discussion?.goal && (
        <p className="hint">
          {discussion.goalState?.auto ? "Auto goal" : "Goal"}: {discussion.goal}
        </p>
      )}
      {task.description && (
        <p className="task-description as-typed">{task.description}</p>
      )}
      <div>
        {person("driver", "Driver", "Start", task.driver)}
        {person("reviewer", "Reviewer", "Review", task.reviewer)}
      </div>
      {run && (
        <Field label="Latest run">
          <RunButton
            state={state}
            run={run}
            agent={participants.find((one) => one.id === run.participantId)}
            onClick={() => onRun(run.id)}
          />
        </Field>
      )}
      <TaskResults state={state} task={task} />
      {related("Depends on", needs)}
      {related("Needed by", neededBy)}
      {related("Part of", partOf)}
      {related("Subtasks", subtasks)}
      {(paths.length > 0 || task.driver) && (
        <Field label="Files">
          {paths.length > 0 ? (
            paths.map((path) => (
              <code key={path} className="folder-path">
                {path}
              </code>
            ))
          ) : (
            <span className="hint">Whole project</span>
          )}
        </Field>
      )}
      {!done && open.length > 0 && (
        <p className="hint">Waiting for {idsOf(open)}.</p>
      )}
      {problem && <Problem>{problem}</Problem>}
      <div className="field-row">
        {!isHeld &&
          (done
            ? button(
                "Reopen",
                () => change("reopen"),
                settled.length > 0 ? `Used by ${idsOf(settled)}` : undefined,
              )
            : button(
                "Mark done",
                () => change("finish"),
                open.length > 0 ? `Waiting for ${idsOf(open)}` : undefined,
              ))}
        {!isHeld && button("Edit", onEdit)}
        {!done && button("Add subtask", onAddSubtask)}
        {!isHeld &&
          button(
            "Delete",
            () => setRemoving(task),
            users.length > 0 ? `Used by ${idsOf(users)}` : undefined,
          )}
      </div>
      {removing && (
        <ConfirmDialog
          question={`Delete ${id}?`}
          action="Delete"
          onConfirm={async () => {
            const request = { action: "remove", ...refOf(removing) } as const;
            await threadsApi.task(threadId, request);
            onSelect();
          }}
          onClose={() => setRemoving(undefined)}
        >
          {removing.title}
        </ConfirmDialog>
      )}
    </div>
  );
}

interface RunButtonProps {
  state: ThreadState;
  run: Run;
  agent?: Participant;
  onClick: () => void;
}

/** What became of a run. The button opens it. */
const RunButton = ({ state, run, agent, onClick }: RunButtonProps) => {
  const name = agent?.name ?? "";
  return (
    <button type="button" className="task-run" onClick={onClick}>
      <AgentName name={name} adapterId={agent?.agent?.adapterId} />
      <span>
        {run.role === "reviewer" ? "Reviewer" : "Driver"} ·{" "}
        {isUnfinished(run)
          ? stateOfRun(state, run)
          : (outcomeOf(run, name) ?? "Finished")}
      </span>
      <IconChevron size={12} />
    </button>
  );
};
