import { useMemo, useState } from "react";
import styles from "../../styles/tasks.css?inline";
import { agentsApi } from "../../api/threads";
import type { WorkTask } from "../../contract";
import { usePolling } from "../../hooks/usePolling";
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
export function TaskBoard({ state, selectedId, onSelect, onRun }: Props) {
  const { thread, runs, tasks: saved = NO_TASKS } = state;
  const tasks = useMemo(
    () => readBoard(saved, runs, thread.participants),
    [saved, runs, thread.participants],
  );
  const [view, setView] = useState<"list" | "graph">("list");
  const [form, setForm] = useState<Form>();
  /** Where the focus goes back to: this task, or else "New task". */
  const [lastId, setLastId] = useState<string>();
  // A draft says what its agent may do. The board asks before there is one, so
  // that nobody has to wait for it.
  const isDraft = form?.kind === "draft";
  const machines = usePolling(agentsApi.environments, 30_000, isDraft);

  const selected = tasks.find(({ id }) => id === selectedId);
  const select = (id?: string) => {
    setLastId(id ?? selected?.id);
    onSelect(id);
  };
  const open = (next: Form) => {
    setLastId(selected?.id ?? "");
    setForm(next);
  };
  const close = () => setForm(undefined);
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
          machines={machines}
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
    const goal = thread.discussion?.goal;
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
          {goal && <span className="hint">Goal</span>}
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
      {/* Like index.css, it must not be a file of its own. See main.tsx. */}
      <style href="porta-tasks" precedence="default">
        {styles}
      </style>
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
