import { useId, useState, type FormEvent } from "react";
import { driverOf } from "../../../../proxy/src/access-options.js";
import { threadsApi } from "../../api/threads";
import type { Thread } from "../../contract";
import { useAction } from "../../hooks/useAction";
import {
  carryOver,
  choicesFor,
  refOf,
  toEntries,
  toFields,
  type BoardTask,
  type TaskEntries,
} from "../../transforms/taskBoard";
import { activeAgents } from "../../transforms/threadTimeline";
import { newId } from "../../utils/newId";
import { Choice, Field, TextField } from "../ui/Field";
import { Problem } from "../ui/Problem";
import { Select } from "../ui/Select";
import { TaskChanged } from "./TaskChanged";
import { TaskHeading } from "./TaskHeading";

interface Props {
  thread: Thread;
  tasks: BoardTask[];
  /** The task to change, as it is now. Missing for a new one. */
  task?: BoardTask;
  /** What a new task is part of. */
  parentId?: string;
  onClose: () => void;
}

const NONE = { value: "", label: "None" };

/** Everything that the human sets for a task. Nobody starts to work on it. */
export function TaskForm({ thread, tasks, task, parentId, onClose }: Props) {
  const agents = activeAgents(thread.participants);
  /** The version that the human has in front of them. */
  const [seen, setSeen] = useState(task);
  const [clientTaskId, setClientTaskId] = useState(newId);
  const [entries, setEntries] = useState(() =>
    toEntries(task ?? { parentId, driverId: driverOf(agents)?.id }),
  );
  const { problem, busy, run } = useAction();
  const hintId = useId();
  const { parents, needs } = choicesFor(tasks, entries, task);
  const isOutdated =
    !busy && !!task && (task.isHeld || task.revision !== seen?.revision);

  const change = (more: Partial<TaskEntries>) => {
    if (problem && !seen) setClientTaskId(newId());
    setEntries((before) => ({ ...before, ...more }));
  };
  const goOnWith = (latest: BoardTask, next: TaskEntries) =>
    void run(async () => {
      setEntries(next);
      setSeen(latest);
    });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    // Whoever and whatever is gone by now is not on the lists any more either.
    const isHere = (id: string) =>
      [...agents, ...tasks].some((one) => one.id === id);
    const fields = toFields({
      ...entries,
      driverId: isHere(entries.driverId) ? entries.driverId : "",
      reviewerId: isHere(entries.reviewerId) ? entries.reviewerId : "",
      parentId: isHere(entries.parentId) ? entries.parentId : "",
      dependsOn: entries.dependsOn.filter(isHere),
    });
    const isSaved = await run(() =>
      threadsApi.task(
        thread.id,
        seen
          ? { action: "edit", ...refOf(seen), fields }
          : { action: "create", fields, clientTaskId },
      ),
    );
    if (isSaved) onClose();
  };

  /** Swap a pair in one edit, never assign both roles to the same person. */
  const person = (key: "driverId" | "reviewerId", label: string) => {
    const other = key === "driverId" ? "reviewerId" : "driverId";
    const current = agents.find(({ id }) => id === entries[key]);
    return (
      <Field label={label}>
        <Select
          label={label}
          value={entries[key]}
          placeholder={NONE.label}
          options={[
            NONE,
            ...agents.map(({ id, name, handle }) => ({
              value: id,
              label: name,
              note:
                `@${handle}` +
                (id === entries[other] && current ? " · Swap roles" : ""),
              disabled:
                key === "reviewerId" && id === entries[other] && !current,
            })),
          ]}
          onChange={(id) =>
            change({
              [key]: id,
              ...(id &&
                id === entries[other] && { [other]: current?.id ?? "" }),
            })
          }
        />
      </Field>
    );
  };

  return (
    <form className="task-form" onSubmit={(event) => void save(event)}>
      <TaskHeading>{task ? `Edit ${task.id}` : "New task"}</TaskHeading>
      <Field label="Title">
        <TextField
          label="Title"
          required
          maxLength={200}
          autoFocus={!task}
          value={entries.title}
          onChange={({ target }) => change({ title: target.value })}
        />
      </Field>
      <Field label="Description">
        <textarea
          className="text-field"
          aria-label="Description"
          maxLength={4096}
          rows={4}
          value={entries.description}
          onChange={({ target }) => change({ description: target.value })}
        />
      </Field>
      <div className="task-people">
        {person("driverId", "Driver")}
        {person("reviewerId", "Reviewer")}
      </div>
      <Field label="Files">
        <textarea
          className="text-field task-paths"
          aria-label="Files"
          aria-describedby={hintId}
          placeholder="Whole project"
          rows={2}
          spellCheck={false}
          autoCapitalize="off"
          value={entries.paths}
          onChange={({ target }) => change({ paths: target.value })}
        />
        <span id={hintId} className="hint">
          One project path per line. Empty reserves the whole project.
        </span>
      </Field>
      {needs.length > 0 && (
        <Field label="Depends on">
          <div className="share-list" role="group" aria-label="Depends on">
            {needs.map(({ id, title }) => (
              <Choice
                key={id}
                type="checkbox"
                checked={entries.dependsOn.includes(id)}
                onChange={() =>
                  change({
                    dependsOn: entries.dependsOn.includes(id)
                      ? entries.dependsOn.filter((other) => other !== id)
                      : [...entries.dependsOn, id],
                  })
                }
              >
                <span className="task-id">{id}</span> {title}
              </Choice>
            ))}
          </div>
        </Field>
      )}
      {parents.length > 0 && (
        <Field label="Parent">
          <Select
            label="Parent"
            value={entries.parentId}
            placeholder={NONE.label}
            options={[
              NONE,
              ...parents.map(({ id, title }) => ({
                value: id,
                label: `${id} ${title}`,
              })),
            ]}
            onChange={(id) => change({ parentId: id })}
          />
        </Field>
      )}
      {isOutdated && seen ? (
        <TaskChanged
          seen={seen}
          task={task}
          onLoadLatest={() => goOnWith(task, toEntries(task))}
          onKeepMine={() => goOnWith(task, carryOver(entries, seen, task))}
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
          disabled={busy || isOutdated || !entries.title.trim()}
        >
          {task ? "Save" : "Create"}
        </button>
      </div>
    </form>
  );
}
