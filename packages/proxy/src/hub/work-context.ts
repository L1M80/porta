/** The small, factual part of a shared workspace that may travel to an agent. */
import type { Run, RunActivity, WorkTask } from "../contract/index.js";
import { activityCounts } from "../activity-counts.js";
import { waitsFor } from "./tasks.js";
import { visibleTask } from "./handoff.js";
import {
  isLost,
  isUnfinished,
  mayRead,
  type ThreadState,
} from "./thread-state.js";

interface Progress {
  activity: ReadonlyMap<string, RunActivity>;
}

export interface Workspace {
  state: ThreadState;
  live: ReadonlyMap<string, Progress>;
}

/**
 * Read at the same boundary as messages, including on an accepted live update.
 * Never use message text, activity details, paths, approvals, drafts or results.
 */
export function sharedWork(
  { state, live }: Workspace,
  run: Run,
  limit = 6000,
  scope?: ReadonlySet<string>,
) {
  if (run.bid || state.agents().length < 2) return;
  const reader = state.participants.get(run.participantId)!;
  const visible = new Map<string, WorkTask>();
  for (const task of state.tasks.values()) {
    if ((!scope || scope.has(task.id)) && visibleTask(state, task, reader.id))
      visible.set(task.id, task);
  }
  const handle = (id?: string) =>
    id ? state.participants.get(id)?.handle : undefined;
  const taskId = (id?: string) => (id && visible.has(id) ? id : undefined);
  const peers = [];
  const latest = new Map<string, Run>();
  for (const turn of state.runs.values()) {
    if (turn.bid || turn.id === run.id) continue;
    if (scope && (!turn.taskId || !scope.has(turn.taskId))) continue;
    const active = isUnfinished(turn) || isLost(turn);
    if (!active && !turn.taskId) continue;
    const message = state.message(turn.triggerId);
    if (!message || !mayRead(message, reader.id)) continue;
    if (turn.taskId) latest.set(turn.taskId, turn);
    if (turn.participantId === reader.id || !active) continue;
    if (state.participants.get(turn.participantId)?.leftAt) continue;
    peers.push({
      agent: handle(turn.participantId),
      message: state.messageNumber(message.id),
      task: taskId(turn.taskId),
      role: turn.role,
      status: isLost(turn) ? "unconfirmed" : turn.status,
      ...activityCounts(live.get(turn.id)?.activity.values() ?? []),
    });
  }
  if (!peers.length && !visible.size) return;
  const relevant = new Set([run.taskId, ...peers.map((p) => p.task)]);
  const mine = visible.get(run.taskId ?? "");
  for (const id of mine?.dependsOn ?? []) relevant.add(id);
  const priority = (task: WorkTask) =>
    task.id === run.taskId
      ? 0
      : relevant.has(task.id)
        ? 1
        : task.goalMessageId && task.goalMessageId === run.goalMessageId
          ? 2
          : task.done
            ? 5
            : [task.driverId, task.reviewerId].includes(reader.id)
              ? 3
              : 4;
  const tasks = [...visible.values()].sort((a, b) => priority(a) - priority(b));
  const board = [];
  let space = limit;
  for (const task of tasks) {
    const previous = latest.get(task.id);
    const entry = {
      id: task.id,
      title: task.title,
      revision: task.revision,
      goal:
        (task.goalMessageId && task.goalMessageId === run.goalMessageId) ||
        undefined,
      awaitingReview: !!task.reviewOf || undefined,
      parent: taskId(task.parentId),
      driver: handle(task.driverId),
      reviewer: handle(task.reviewerId),
      dependsOn: task.dependsOn.filter((id) => visible.has(id)),
      blocked: !!waitsFor(state, task) || undefined,
      done: task.done,
      lastRun: previous && {
        role: previous.role,
        status: isLost(previous) ? "unconfirmed" : previous.status,
      },
    };
    space -= JSON.stringify(entry).length;
    if (space < 0) break;
    board.push(entry);
  }
  return {
    currentTask: taskId(run.taskId),
    active: peers.slice(0, 20),
    tasks: board.length ? board : undefined,
    remainingTasks: tasks.length - board.length || undefined,
    remainingRuns: peers.length > 20 ? peers.length - 20 : undefined,
  };
}

/** Prompt only. Keep the public tasks_read response and the selection budget
 * unchanged. Missing optional cells become null, never false, zero or []. */
function compact<T extends object>(records: T[], original: object[] = records) {
  if (records.length < 2) return original;
  const keys = new Set<keyof T>();
  for (const record of records)
    for (const key of Object.keys(record) as (keyof T)[])
      if (record[key] !== undefined) keys.add(key);
  const columns = [...keys];
  const rows = records.map((record) => columns.map((key) => record[key]));
  const table = { columns, rows };
  // Sparse rows pad missing cells with null. A small character saving can
  // cost more tokens, so require at least a header's worth of savings.
  const saved = JSON.stringify(original).length - JSON.stringify(table).length;
  return saved >= JSON.stringify(columns).length ? table : original;
}

export function workContext(shared: ReturnType<typeof sharedWork>) {
  if (!shared) return;
  const { tasks } = shared;
  return JSON.stringify({
    ...shared,
    active: compact(shared.active),
    tasks:
      tasks &&
      compact(
        tasks.map(({ lastRun, ...task }) => ({
          ...task,
          "lastRun.role": lastRun?.role,
          "lastRun.status": lastRun?.status,
        })),
        tasks,
      ),
  });
}
