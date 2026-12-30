/** The small, factual part of a shared workspace that may travel to an agent. */
import type { Run, RunActivity, WorkTask } from "../contract/index.js";
import {
  isLost,
  isUnfinished,
  mayRead,
  type ThreadState,
} from "./thread-state.js";

interface Progress {
  activity: ReadonlyMap<string, RunActivity>;
}

interface Workspace {
  state: ThreadState;
  live: ReadonlyMap<string, Progress>;
}

function counts(live?: Progress) {
  let commands = 0;
  let changes = 0;
  let delegations = 0;
  if (live)
    for (const { item } of live.activity.values()) {
      if (item.kind === "command") commands++;
      if (item.kind === "file_change") changes++;
      if (item.kind === "subagent" && item.action === "invoke") delegations++;
    }
  return {
    commands: commands || undefined,
    changes: changes || undefined,
    delegations: delegations || undefined,
  };
}

/**
 * Read at the same boundary as messages, including on an accepted live update.
 * Never use message text, activity details, paths, approvals, drafts or results.
 */
export function workContext(
  { state, live }: Workspace,
  run: Run,
): string | undefined {
  if (run.bid || state.agents().length < 2) return;
  const reader = state.participants.get(run.participantId)!;
  const visible = new Map<string, WorkTask>();
  for (const task of state.tasks.values()) {
    if ((state.taskSharedAt.get(task.id) ?? 0) >= (reader.joinedSeq ?? 0))
      visible.set(task.id, task);
  }
  const handle = (id?: string) =>
    id ? state.participants.get(id)?.handle : undefined;
  const taskId = (id?: string) => (id && visible.has(id) ? id : undefined);
  const peers = [];
  const latest = new Map<string, Run>();
  for (const turn of state.runs.values()) {
    if (turn.bid || turn.id === run.id) continue;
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
      ...counts(live.get(turn.id)),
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
        : task.done
          ? 4
          : [task.driverId, task.reviewerId].includes(reader.id)
            ? 2
            : 3;
  const tasks = [...visible.values()].sort((a, b) => priority(a) - priority(b));
  const board = [];
  let space = 6000;
  for (const task of tasks) {
    const previous = latest.get(task.id);
    const entry = {
      id: task.id,
      title: task.title,
      parent: taskId(task.parentId),
      driver: handle(task.driverId),
      reviewer: handle(task.reviewerId),
      dependsOn: task.dependsOn.filter((id) => visible.has(id)),
      blocked:
        task.dependsOn.some((id) => !state.tasks.get(id)?.done) || undefined,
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
  return JSON.stringify({
    currentTask: taskId(run.taskId),
    active: peers.slice(0, 20),
    tasks: board.length ? board : undefined,
    remainingTasks: tasks.length - board.length || undefined,
    remainingRuns: peers.length > 20 ? peers.length - 20 : undefined,
  });
}
