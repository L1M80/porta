import { useMemo, useState } from "react";
import type { EnvironmentInfo, WorkTask } from "../../contract";
import {
  readBoard,
  type BoardTask,
  type TaskRole,
} from "../../transforms/taskBoard";
import type { ThreadState } from "../../transforms/threadState";
import { IconPlus } from "../Icons";
import { TaskDetail } from "./TaskDetail";
import { TaskDraft } from "./TaskDraft";
import { TaskForm } from "./TaskForm";
import { TaskGraph } from "./TaskGraph";
import { TaskList } from "./TaskList";

interface Props {
  state: ThreadState;
  environments: EnvironmentInfo[];
  selectedId?: string;
  onSelect: (id?: string) => void;
  /** Shows what an agent does in a run, or has done. */
  onRun: (id: string) => void;
}

/** What the human writes. It stays until they are done with it. */
type Form =
  | { kind: "create"; parentId?: string }
  | { kind: "edit"; task: BoardTask }
  | { kind: "draft"; task: BoardTask; role: TaskRole };

const NO_TASKS: WorkTask[] = [];

/** The work of a thread in tasks: what is done, what waits, and who does it. */
export function TaskBoard({
  state,
  environments,
  selectedId,
  onSelect,
  onRun,
}: Props) {
  const { thread, runs, tasks: saved = NO_TASKS } = state;
  const tasks = useMemo(
    () => readBoard(saved, runs, thread.participants),
    [saved, runs, thread.participants],
  );
  const [view, setView] = useState<"list" | "graph">("list");
  const [form, setForm] = useState<Form>();
  /** Where the focus goes back to: this task, or else "New task". */
  const [lastId, setLastId] = useState<string>();

  const selected = tasks.find(({ id }) => id === selectedId);
  const select = (id?: string) => {
    setLastId(id ?? selected?.id);
    onSelect(id);
  };
  const open = (next: Form) => {
    setLastId(selected?.id ?? "");
    setForm(next);
  };
  // A save can finish in a hidden tab or after a different form opened.
  const close = () =>
    setForm((current) => (current === form ? undefined : current));
  /** Somebody can have changed or deleted it since the form was opened. */
  const latest = (task: BoardTask) =>
    tasks.find(({ id }) => id === task.id) ?? task;

  const content = () => {
    if (form?.kind === "draft")
      return (
        <TaskDraft
          state={state}
          task={latest(form.task)}
          role={form.role}
          environments={environments}
          onClose={close}
        />
      );
    if (form)
      return (
        <TaskForm
          thread={thread}
          tasks={tasks}
          {...(form.kind === "edit"
            ? { task: latest(form.task) }
            : { parentId: form.parentId })}
          onClose={close}
        />
      );
    if (selected)
      return (
        <TaskDetail
          state={state}
          task={selected}
          tasks={tasks}
          onSelect={select}
          onRun={onRun}
          onDraft={(role) => open({ kind: "draft", task: selected, role })}
          onEdit={() => open({ kind: "edit", task: selected })}
          onAddSubtask={() => open({ kind: "create", parentId: selected.id })}
        />
      );
    return overview();
  };

  const overview = () => {
    const { goal, goalState } = thread.discussion ?? {};
    const has = (id: string) => tasks.some((task) => task.id === id);
    const View = view === "list" ? TaskList : TaskGraph;
    const viewButton = (kind: typeof view, label: string) => (
      <button
        type="button"
        className="task-view"
        aria-pressed={view === kind}
        onClick={() => {
          setView(kind);
          setLastId(undefined); // The focus stays on this button.
        }}
      >
        {label}
      </button>
    );
    return (
      <>
        <header className="task-goal">
          {goal && (
            <span className="hint">
              {goalState?.auto ? "Auto goal" : "Goal"}
            </span>
          )}
          <h2 title={goal ?? thread.title}>{goal ?? thread.title}</h2>
          {tasks.length > 0 && <Progress tasks={tasks} />}
        </header>
        <div className="task-tools">
          {tasks.length > 0 && (
            <div role="group" aria-label="View">
              {viewButton("list", "List")}
              {viewButton("graph", "Graph")}
            </div>
          )}
          <button
            type="button"
            className="main-header-btn"
            autoFocus={lastId !== undefined && !has(lastId)}
            onClick={() => open({ kind: "create" })}
          >
            <IconPlus size={12} /> New task
          </button>
        </div>
        {tasks.length > 0 ? (
          <View tasks={tasks} lastId={lastId} onSelect={select} />
        ) : (
          <p className="hint">No tasks yet.</p>
        )}
      </>
    );
  };

  return (
    // Another key begins at the top again, however far down the last one was.
    <section
      key={form?.kind ?? selected?.id ?? "overview"}
      className="task-board"
      aria-label="Tasks"
    >
      {content()}
    </section>
  );
}

const Progress = ({ tasks }: { tasks: BoardTask[] }) => {
  const done = tasks.filter((task) => task.done).length;
  return (
    <label className="task-progress">
      <progress max={tasks.length} value={done} />
      {done} of {tasks.length} done
    </label>
  );
};
