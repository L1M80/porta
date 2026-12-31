/** A substitute inherits work, never the previous participant's permissions. */
import { driverOf } from "../access-options.js";
import type {
  Discussion,
  Participant,
  Run,
  RunActivity,
  WorkTask,
} from "../contract/index.js";
import { quotaOf } from "./listeners.js";
import {
  isLost,
  isUnfinished,
  mayRead,
  type ThreadState,
} from "./thread-state.js";

export type Connected = (participant: Participant) => boolean;

/** A failed model call does not prove a child stopped or an action was
 * approved. Never route around a refusal or an uncertain delivery. */
export function unsafeActions(
  state: ThreadState,
  run: Run,
  activity: Iterable<RunActivity>,
) {
  if (run.steers?.some((s) => s.status !== "accepted")) return true;
  for (const a of state.approvals.values())
    if (a.runId === run.id && a.status !== "allowed" && a.status !== "answered")
      return true;
  const finished = (status?: string) =>
    status === "done" || status === "failed" || status === "canceled";
  const pending = new Set<string>();
  for (const { item } of activity) {
    if (item.kind === "agent_message") continue;
    if (!finished(item.status)) return true;
    if (item.kind !== "subagent") continue;
    const startsWork = item.action === "invoke" || item.action === "message";
    if (startsWork && !item.agents.length && item.status === "done")
      return true;
    for (const child of item.agents) {
      // A completed call can leave its child working on a shared server.
      // A later listing without a status confirms nothing either way.
      if (!startsWork && !child.status) continue;
      if (finished(child.status)) {
        if (child.id) pending.delete(child.id);
      } else if (child.id) pending.add(child.id);
      else return true;
    }
  }
  return pending.size > 0;
}

export function substitute(
  state: ThreadState,
  discussion: Discussion,
  participantId: string,
  messageId: string,
  review: boolean,
  connected: Connected,
  task?: WorkTask,
): { participantId: string; takeoverOf?: string } | string {
  const limit = quotaOf(discussion, participantId);
  if (!limit) return { participantId };
  const owner = state.participants.get(participantId)!;
  const message = state.message(messageId);
  const driver = driverOf(state.agents());
  const name = owner.name + " reached its quota.";
  if (task?.fixedAssignment || (!review && driver))
    return name + " Change the assignment or wait for quota to reset.";
  // Without a thread Driver the planner's roles apply only to that task.
  const candidates = state.agents().filter((p) => {
    const agent = p.agent!;
    return (
      discussion.goalState!.team.includes(p.id) &&
      !quotaOf(discussion, p.id) &&
      (!review ||
        (p.id !== task?.driverId &&
          p.id !== message?.authorId &&
          p.id !== driver?.id)) &&
      (review || agent.access !== "plan") &&
      agent.environmentId === owner.agent!.environmentId &&
      agent.cwd === owner.agent!.cwd &&
      message &&
      mayRead(message, p.id) &&
      (!task || (state.taskSharedAt.get(task.id) ?? 0) >= (p.joinedSeq ?? 0)) &&
      !state.runsOf(p.id).some((r) => isUnfinished(r) || isLost(r)) &&
      connected(p)
    );
  });
  const next =
    candidates.find((p) => p.id !== task?.reviewerId) ?? candidates[0];
  if (!next)
    return (
      name + " No eligible replacement for " + (task?.id ?? "this goal") + "."
    );
  return { participantId: next.id, takeoverOf: limit.runId };
}

export function recordQuota(discussion: Discussion, run: Run): Discussion {
  const { resetAt } = run.error!;
  return {
    ...discussion,
    quota: {
      ...discussion.quota,
      [run.participantId]: {
        runId: run.id,
        ...(resetAt && Date.parse(resetAt) > Date.now() ? { resetAt } : {}),
      },
    },
  };
}
