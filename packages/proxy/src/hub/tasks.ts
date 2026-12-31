/** A board change and the run that claims it are saved in the same event batch. */
import { posix } from "node:path";
import type {
  Run,
  StartTaskRequest,
  TaskFields,
  TaskRef,
  TaskRequest,
  ThreadEventBody,
  WorkTask,
} from "../contract/index.js";
import { conflict, invalid, notFound } from "./errors.js";
import { isLost, isUnfinished, type ThreadState } from "./thread-state.js";

const stale = () =>
  conflict("task_changed", "The task has changed. Check its current details.");

function current(state: ThreadState, ref: TaskRef): WorkTask {
  const task = state.tasks.get(ref.id);
  if (!task) throw notFound("task");
  if (task.revision !== ref.revision) throw stale();
  return task;
}

/** Unconfirmed stops can still be writing. Only confirmed endings free a claim. */
function reservations(state: ThreadState): Map<string, Run> {
  const active = new Map<string, Run>();
  for (const run of state.runs.values()) {
    if (run.taskId && (isUnfinished(run) || isLost(run)))
      active.set(run.taskId, run);
  }
  return active;
}

function busy(id: string): never {
  throw conflict(
    "task_busy",
    id + " already has a run in progress or awaiting confirmation.",
  );
}

function relative(path: string): string {
  const parts = path.trim().replaceAll("\\", "/").split("/");
  if (!parts[0] || parts.includes("..") || /[\p{C}:*?]/u.test(path))
    throw invalid("Use project-relative files or directories.");
  const name = parts.filter((part) => part && part !== ".").join("/");
  if (!name) throw invalid("Leave paths empty to reserve the project.");
  return name;
}

export function cleanFields(
  state: ThreadState,
  fields: TaskFields,
): TaskFields {
  const title = fields.title.trim();
  if (!title) throw invalid("Give the task a title.");
  const { driverId, reviewerId, parentId } = fields;
  const agents = state.agents();
  for (const id of [driverId, reviewerId]) {
    if (id && !agents.some((p) => p.id === id))
      throw invalid("Choose a participant in this thread.");
  }
  if (driverId && driverId === reviewerId)
    throw invalid("Choose a different Reviewer from the Driver.");
  const description = fields.description?.trim();
  return {
    title,
    ...(description ? { description } : {}),
    ...(driverId ? { driverId } : {}),
    ...(reviewerId ? { reviewerId } : {}),
    ...(parentId ? { parentId } : {}),
    dependsOn: [...new Set(fields.dependsOn)],
    paths: [...new Set(fields.paths.map(relative))],
  };
}

/** Finishing a parent also waits on its children. Check the union for deadlocks. */
function validate(tasks: Map<string, WorkTask>, active: Map<string, Run>) {
  const waits = new Map<string, string[]>();
  for (const task of tasks.values()) waits.set(task.id, [...task.dependsOn]);
  for (const task of tasks.values()) {
    if (task.parentId) {
      const children = waits.get(task.parentId);
      if (!children) throw invalid("Choose an existing parent.");
      children.push(task.id);
    }
  }
  const seen = new Set<string>();
  const stack = new Set<string>();
  function visit(id: string) {
    if (seen.has(id)) return;
    if (stack.has(id)) throw invalid("This change would create a cycle.");
    stack.add(id);
    for (const other of waits.get(id)!) {
      const prerequisite = tasks.get(other);
      if (!prerequisite) throw invalid("Choose an existing dependency.");
      visit(other);
      const task = tasks.get(id)!;
      if (
        !prerequisite.done &&
        (task.done || (active.has(id) && task.dependsOn.includes(other)))
      )
        throw conflict("task_blocked", id + " is waiting for " + other + ".");
    }
    stack.delete(id);
    seen.add(id);
  }
  for (const id of tasks.keys()) visit(id);
}

export const nextTaskId = (state: ThreadState, offset = 0) =>
  "T" + (state.lastTaskNumber + offset + 1);

/** A goal integrates its subtasks after they finish. Manual parents just group work. */
export function waitsFor(state: ThreadState, task: WorkTask) {
  const dependency = task.dependsOn.find((id) => !state.tasks.get(id)?.done);
  if (dependency || !task.goalMessageId) return dependency;
  for (const child of state.tasks.values())
    if (child.parentId === task.id && !child.done) return child.id;
}

/** Check the full graph before writing any of it, including forward references. */
export function newTasks(
  state: ThreadState,
  batch: { fields: TaskFields; clientTaskId?: string }[],
  goalMessageId?: string,
): Extract<ThreadEventBody, { type: "task.saved" }>[] {
  const tasks = new Map(state.tasks);
  if (tasks.size + batch.length > 500)
    throw invalid("A thread can have up to 500 tasks.");
  const events = batch.map(({ fields, clientTaskId }, offset) => {
    const task: WorkTask = {
      ...cleanFields(state, fields),
      id: nextTaskId(state, offset),
      revision: 1,
      done: false,
      ...(goalMessageId ? { goalMessageId } : {}),
    };
    tasks.set(task.id, task);
    return {
      type: "task.saved" as const,
      task,
      ...(clientTaskId ? { clientTaskId } : {}),
    };
  });
  validate(tasks, reservations(state));
  return events;
}

export function taskChange(
  state: ThreadState,
  request: TaskRequest,
): ThreadEventBody {
  if (request.action === "create") return newTasks(state, [request])[0];
  const tasks = new Map(state.tasks);
  const active = reservations(state);
  let next: WorkTask;
  const task = current(state, request);
  if (active.has(task.id)) busy(task.id);
  if (request.action === "remove") {
    for (const other of tasks.values()) {
      if (other.parentId === task.id || other.dependsOn.includes(task.id))
        throw conflict(
          "task_in_use",
          other.id + " still refers to " + task.id + ".",
        );
    }
    return { type: "task.removed", id: task.id };
  }
  if (request.action === "edit") {
    next = {
      ...cleanFields(state, request.fields),
      id: task.id,
      ...(task.goalMessageId ? { goalMessageId: task.goalMessageId } : {}),
      ...(task.goalMessageId &&
      (task.fixedAssignment ||
        task.driverId !== request.fields.driverId ||
        task.reviewerId !== request.fields.reviewerId)
        ? { fixedAssignment: true }
        : {}),
      revision: task.revision + 1,
      done: task.done,
    };
  } else {
    const { reviewOf: _review, ...rest } = task;
    next = {
      ...rest,
      revision: task.revision + 1,
      done: request.action === "finish",
    };
  }
  tasks.set(next.id, next);
  validate(tasks, active);
  return { type: "task.saved", task: next };
}

/** A revised prerequisite invalidates an integration or review already
 * reserved, running or submitted. Persist this in the same batch. */
export function invalidatedAssignments(
  state: ThreadState,
  changes: ThreadEventBody[],
): ThreadEventBody[] {
  const changed = new Set<string>();
  const parents = new Set<string>();
  for (const event of changes) {
    if (event.type !== "task.saved" && event.type !== "task.removed") continue;
    const id = event.type === "task.saved" ? event.task.id : event.id;
    changed.add(id);
    const previous = state.tasks.get(id)?.parentId;
    if (previous) parents.add(previous);
    if (event.type === "task.saved" && event.task.parentId)
      parents.add(event.task.parentId);
  }
  const events: ThreadEventBody[] = [];
  if (!changed.size) return events;
  const working = new Set(
    state
      .unfinishedRuns()
      .filter((r) => r.goalMessageId && r.taskId)
      .map((r) => r.taskId),
  );
  for (const task of state.tasks.values()) {
    if (!(task.reviewOf || working.has(task.id)) || changed.has(task.id))
      continue;
    if (parents.has(task.id) || task.dependsOn.some((id) => changed.has(id))) {
      const { reviewOf, ...rest } = task;
      events.push({
        type: "task.saved",
        task: { ...rest, revision: task.revision + 1 },
      });
    }
  }
  return events;
}

/** Compare reservations in the agent's filesystem, not the hub's filesystem. */
function roots(directory: string | undefined, paths: string[]): string[] {
  const cwd = directory?.replaceAll("\\", "/");
  return (paths.length ? paths : ["."]).map((path) =>
    posix
      .join(cwd || ".", path, "/")
      .normalize("NFC")
      .toLowerCase(),
  );
}

export function overlap(
  state: ThreadState,
  current: WorkTask,
  other: WorkTask,
): boolean {
  const a = state.participants.get(current.driverId!)!.agent!;
  const b = state.participants.get(other.driverId!)!.agent!;
  if (a.environmentId !== b.environmentId) return false;
  // Without both working directories the thread project is the only known root.
  const scoped = a.cwd && b.cwd;
  if (!scoped && (!current.paths.length || !other.paths.length)) return true;
  const left = roots(scoped ? a.cwd : undefined, current.paths);
  const right = roots(scoped ? b.cwd : undefined, other.paths);
  return left.some((x) =>
    right.some((y) => x.startsWith(y) || y.startsWith(x)),
  );
}

type Claim = Pick<StartTaskRequest, "id" | "participantId" | "role"> & {
  revision?: number;
};

export function claimTask(
  state: ThreadState,
  claim: Claim,
  replacement?: WorkTask,
): WorkTask {
  const task = replacement ?? state.tasks.get(claim.id);
  if (!task) throw notFound("task");
  const assigned = claim.role === "driver" ? task.driverId : task.reviewerId;
  if (
    assigned !== claim.participantId ||
    (claim.revision !== undefined && claim.revision !== task.revision)
  )
    throw stale();
  if (task.done) throw conflict("task_done", "Reopen this task first.");
  const active = reservations(state);
  if (active.has(task.id)) busy(task.id);
  const waits = waitsFor(state, task);
  if (waits)
    throw conflict("task_blocked", task.id + " is waiting for " + waits + ".");
  // Reviewers can read together, but a goal review must see a stable result.
  if (claim.role === "driver" || (task.goalMessageId && task.driverId)) {
    for (const [id, run] of active) {
      const other = state.tasks.get(id);
      if (
        other &&
        other.driverId &&
        (run.role === "driver" ||
          (claim.role === "driver" && other.goalMessageId)) &&
        overlap(state, task, other)
      )
        throw conflict(
          "task_overlap",
          id + " already reserves part of this work area.",
        );
    }
  }
  // A new implementation supersedes the earlier request for review.
  const { reviewOf, ...rest } = task;
  return {
    ...rest,
    revision: task.revision + 1,
    ...(claim.role === "reviewer" && reviewOf ? { reviewOf } : {}),
  };
}
