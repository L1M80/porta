/** What the task board of a thread shows and offers. The server decides. */

import { isLost } from "../../../proxy/src/hub/thread-state.js";
import type {
  Participant,
  Run,
  TaskFields,
  TaskRef,
  WorkTask,
} from "../contract";
import { NEEDS_ANSWER } from "./agentState";
import { isUnfinished } from "./threadState";
import { byStart } from "./threadTimeline";

export type TaskRole = NonNullable<Run["role"]>;

/** How a task looks. Its label says the same in a word or two. */
export type TaskTone =
  "open" | "blocked" | "active" | "asking" | "failed" | "done";

/** A task, and what its thread says about it. */
export interface BoardTask extends WorkTask {
  tone: TaskTone;
  label: string;
  /** The one at work, or else one that got lost, or else the last one. */
  run?: Run;
  /** Nobody can change or start it before it is sure that the run is over. */
  isHeld: boolean;
  /** They can have left the thread since. */
  driver?: Participant;
  reviewer?: Participant;
}

export function readBoard(
  tasks: WorkTask[],
  runs: Record<string, Run>,
  participants: Participant[],
): BoardTask[] {
  const people = new Map(participants.map((person) => [person.id, person]));
  const done = new Set(tasks.filter((task) => task.done).map(({ id }) => id));
  const allRuns = Object.values(runs)
    .filter(({ taskId }) => taskId)
    .sort(byStart);

  return tasks.map((task) => {
    const own = allRuns.filter(({ taskId }) => taskId === task.id);
    // Whatever follows up on a run at work only waits behind it.
    const held = own.find(isUnfinished) ?? own.filter(isLost).at(-1);
    const run = held ?? own.at(-1);
    const driver = people.get(task.driverId ?? "");
    const isBlocked =
      task.dependsOn.some((id) => !done.has(id)) ||
      (!!task.goalMessageId &&
        tasks.some((t) => t.parentId === task.id && !t.done));
    return {
      ...task,
      ...lookOf(task, run, isBlocked, !!driver && !driver.leftAt),
      run,
      isHeld: !!held,
      driver,
      reviewer: people.get(task.reviewerId ?? ""),
    };
  });
}

function lookOf(
  { done, goalMessageId, reviewOf }: WorkTask,
  run: Run | undefined,
  isBlocked: boolean,
  hasDriver: boolean,
): Pick<BoardTask, "tone" | "label"> {
  if (done) return { tone: "done", label: "Done" };
  const isReview = run?.role === "reviewer";
  if (run?.status === "waiting") return { tone: "asking", label: NEEDS_ANSWER };
  if (run?.status === "queued") return { tone: "active", label: "Queued" };
  if (run?.status === "running")
    return { tone: "active", label: isReview ? "In review" : "In progress" };
  if (run && isLost(run)) return { tone: "failed", label: "Unconfirmed" };
  if (isBlocked) return { tone: "blocked", label: "Blocked" };
  if (goalMessageId && (!run || run.status === "completed")) {
    if (reviewOf) return { tone: "open", label: "To review" };
    if (run?.automatic && isReview) return { tone: "open", label: "Rework" };
    return { tone: "open", label: hasDriver ? "Ready" : "Open" };
  }
  if (!run) return { tone: "open", label: hasDriver ? "Ready" : "Open" };
  if (run.status === "completed")
    return { tone: "open", label: isReview ? "Reviewed" : "To review" };
  if (run.status === "canceled") return { tone: "open", label: "Stopped" };
  return { tone: "failed", label: "Failed" };
}

/** Tells the server which version of a task the human has seen. */
export const refOf = ({ id, revision }: WorkTask): TaskRef => ({
  id,
  revision,
});

// ── How the work is split up ──

export interface TaskNode {
  task: BoardTask;
  children: TaskNode[];
}

export function toTree(tasks: BoardTask[]): TaskNode[] {
  const nodes = new Map(
    tasks.map((task): [string, TaskNode] => [task.id, { task, children: [] }]),
  );
  const top: TaskNode[] = [];
  for (const node of nodes.values())
    (nodes.get(node.task.parentId ?? "")?.children ?? top).push(node);
  return top;
}

// ── What a form has of a task ──

/** All of it, with an empty text for what is not set. */
export interface TaskEntries {
  title: string;
  description: string;
  driverId: string;
  reviewerId: string;
  parentId: string;
  dependsOn: string[];
  /** One in each line. */
  paths: string;
}

const LABELS: Record<keyof TaskEntries, string> = {
  title: "Title",
  description: "Description",
  driverId: "Driver",
  reviewerId: "Reviewer",
  parentId: "Parent",
  dependsOn: "Depends on",
  paths: "Files",
};

export const toEntries = (task: Partial<TaskFields>): TaskEntries => ({
  title: task.title ?? "",
  description: task.description ?? "",
  driverId: task.driverId ?? "",
  reviewerId: task.reviewerId ?? "",
  parentId: task.parentId ?? "",
  dependsOn: task.dependsOn ?? [],
  paths: task.paths?.join("\n") ?? "",
});

export const toFields = (entries: TaskEntries): TaskFields => ({
  title: entries.title.trim(),
  description: entries.description.trim() || undefined,
  driverId: entries.driverId || undefined,
  reviewerId: entries.reviewerId || undefined,
  parentId: entries.parentId || undefined,
  dependsOn: entries.dependsOn,
  paths: entries.paths
    .split("\n")
    .map((path) => path.trim())
    .filter(Boolean),
});

const differences = (one: TaskEntries, other: TaskEntries) =>
  (Object.keys(LABELS) as (keyof TaskEntries)[]).filter(
    (key) => String(one[key]) !== String(other[key]),
  );

/** Names what is different in a task since the human has seen it. */
export const changesSince = (seen: WorkTask, now: WorkTask): string[] =>
  differences(toEntries(seen), toEntries(now)).map((key) => LABELS[key]);

/**
 * Puts what the human has changed into the task as it is now. Everything that
 * they have left alone stays as somebody else has set it since.
 */
export const carryOver = (
  mine: TaskEntries,
  seen: WorkTask,
  now: WorkTask,
): TaskEntries => ({
  ...toEntries(now),
  ...Object.fromEntries(
    differences(mine, toEntries(seen)).map((key) => [key, mine[key]]),
  ),
});

/** A task, and all others that one gets to from it, step by step. */
function reach(id: string, next: (id: string) => string[]): Set<string> {
  const found = new Set([id]);
  // The loop goes on with what it adds itself.
  for (const one of found) for (const other of next(one)) found.add(other);
  return found;
}

/**
 * What a task can still belong to or wait for. A parent waits for its subtasks
 * as well, and the server refuses whatever would then wait for itself.
 */
export function choicesFor(
  tasks: WorkTask[],
  { parentId, dependsOn }: Pick<TaskEntries, "parentId" | "dependsOn">,
  task?: WorkTask,
): { parents: WorkTask[]; needs: WorkTask[] } {
  const id = task?.id ?? "";
  const all = [
    ...tasks.filter((one) => one.id !== id),
    { id, parentId, dependsOn },
  ];
  const needed = reach(id, (one) =>
    all.flatMap((other) => {
      if (other.id === one) return other.dependsOn;
      return other.parentId === one ? other.id : [];
    }),
  );
  const waiting = reach(id, (one) =>
    all.flatMap((other) => {
      if (other.id === one) return other.parentId || [];
      return other.dependsOn.includes(one) ? other.id : [];
    }),
  );
  // Nothing that is done can begin to wait for something that is not.
  const isDone = !!task?.done;
  return {
    parents: tasks.filter(
      (one) =>
        one.id === parentId || (!needed.has(one.id) && (isDone || !one.done)),
    ),
    needs: tasks.filter(
      (one) =>
        dependsOn.includes(one.id) ||
        (!waiting.has(one.id) && (one.done || !isDone)),
    ),
  };
}
