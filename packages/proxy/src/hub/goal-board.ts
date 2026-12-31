/** A human goal can run its own graph. Other tasks are never candidates. */
import { driverOf } from "../access-options.js";
import type { Discussion, Message, Run, WorkTask } from "../contract/index.js";
import { HubError } from "./errors.js";
import { isUnfinished, HUMAN_ID, type ThreadState } from "./thread-state.js";
import { claimTask, overlap, waitsFor } from "./tasks.js";
import { substitute, type Connected } from "./quota.js";

export const newInput = (
  state: ThreadState,
  after: number,
  read?: string[],
  taskId?: string,
) =>
  state.messages.some(
    (m) =>
      m.authorId === HUMAN_ID &&
      m.seq > after &&
      !read?.includes(m.id) &&
      (!m.taskId ||
        (taskId
          ? m.taskId === taskId
          : state.tasks.get(m.taskId)?.goalMessageId ===
            state.discussion?.goalState?.messageId)),
  );

/** A queued review covers the work at submission, not at dispatch. */
export function workStarted(state: ThreadState, run: Run) {
  const submission = run.goalStep === "verify" && state.message(run.triggerId);
  return submission ? submission.seq : (run.startedSeq ?? 0);
}

export function goalTasks(state: ThreadState, discussion: Discussion) {
  const id = discussion.goalState?.messageId;
  return id
    ? [...state.tasks.values()].filter((t) => t.goalMessageId === id)
    : [];
}

export const goalWorker = (run: Run, discussion: Discussion) =>
  !!run.taskId &&
  run.automatic &&
  run.discussionId === discussion.id &&
  !!run.goalMessageId &&
  run.goalMessageId === discussion.goalState?.messageId;

/** A busy session may leave a reservation queued across edits or corrections. */
export function outdatedAssignment(state: ThreadState, run: Run) {
  if (!run.automatic || !run.taskId || !run.goalMessageId) return false;
  const task = state.tasks.get(run.taskId);
  return (
    !task ||
    task.revision !== run.taskRevision ||
    !!waitsFor(state, task) ||
    (run.role === "reviewer" &&
      newInput(state, workStarted(state, run), undefined, run.taskId))
  );
}

export interface Assignment {
  task: WorkTask;
  takeoverOf?: string;
  participantId: string;
  messageId: string;
  role: "driver" | "reviewer";
}

/** Admit another independent branch, not another checkpoint or discussion
 * speaker. claimTask enforces the same file reservations as the manual board. */
export function nextAssignment(
  state: ThreadState,
  discussion: Discussion,
  working: Run[],
  tasks: WorkTask[],
  connected: Connected,
): Assignment | string | undefined {
  const pending = tasks.filter((t) => !t.done);
  if (!pending.length) return;
  const goal = discussion.goalState!;
  const owner = driverOf(state.agents());
  const reviews = pending.filter((task) => {
    const report = task.reviewOf && state.message(task.reviewOf);
    return report && !newInput(state, report.seq, undefined, task.id);
  });
  let reason: string | undefined;
  for (const task of pending) {
    if (waitsFor(state, task)) continue;
    const checking = reviews.includes(task);
    if (
      !checking &&
      task.driverId &&
      reviews.some((r) => r.driverId && overlap(state, task, r))
    )
      continue;
    const participantId = checking ? task.reviewerId : task.driverId;
    const role = checking ? "reviewer" : "driver";
    if (
      !participantId ||
      !goal.team.includes(participantId) ||
      (owner && owner.id !== task.driverId)
    ) {
      reason = "Check the assignment for " + task.id + ".";
      continue;
    }
    const messageId = checking ? task.reviewOf! : goal.messageId!;
    const assignee = substitute(
      state,
      discussion,
      participantId,
      messageId,
      checking,
      connected,
      task,
    );
    if (typeof assignee === "string") {
      reason = assignee;
      continue;
    }
    if (working.some((r) => r.participantId === assignee.participantId))
      continue;
    const replacement: WorkTask | undefined = !assignee.takeoverOf
      ? undefined
      : checking
        ? { ...task, reviewerId: assignee.participantId }
        : {
            ...task,
            driverId: assignee.participantId,
            reviewerId:
              task.reviewerId === assignee.participantId
                ? participantId
                : task.reviewerId,
          };
    try {
      return {
        task: claimTask(
          state,
          {
            id: task.id,
            revision: task.revision,
            role,
            participantId: assignee.participantId,
          },
          replacement,
        ),
        role,
        ...assignee,
        messageId,
      };
    } catch (e) {
      if (!(e instanceof HubError)) throw e;
      reason = e.message;
    }
  }
  return reason ?? "The goal is waiting for a task dependency.";
}

export type Status = "ready" | "verified" | "continue" | "blocked";
export type TaskVerdict = "submitted" | "accepted" | "changes" | "blocked";

export function taskStatus(
  outcome: TaskVerdict | undefined,
  status: Status | undefined,
  planner = false,
) {
  if (!outcome) return status;
  const vote: Status = (
    {
      submitted: "ready",
      accepted: "verified",
      changes: "continue",
      blocked: "blocked",
    } as const
  )[outcome];
  if (status === "blocked" || vote === "blocked") return "blocked";
  // A planner can submit one task and still have more to do on the goal.
  if (planner && outcome === "submitted" && status === "continue") return vote;
  return status && status !== vote ? "continue" : vote;
}

/** A verdict belongs to exactly one live assignment. Neither a delayed answer
 * nor a recovered turn can sign off a different task revision. */
export function taskAfterRun(
  state: ThreadState,
  before: Run,
  ended: Run,
  reply: Message | undefined,
  status: Status | undefined,
): WorkTask | undefined {
  const { discussion } = state;
  if (
    !discussion ||
    discussion.status === "ended" ||
    !goalWorker(ended, discussion) ||
    !isUnfinished(before) ||
    ended.status !== "completed" ||
    !reply ||
    status === "blocked"
  )
    return;
  const task = state.tasks.get(ended.taskId!);
  if (
    !task ||
    task.done ||
    task.goalMessageId !== ended.goalMessageId ||
    task.revision !== ended.taskRevision
  )
    return;
  const changed = newInput(
    state,
    workStarted(state, ended),
    undefined,
    ended.taskId,
  );
  const children = waitsFor(state, task);
  const { reviewOf, ...rest } = task;
  const next = { ...rest, revision: task.revision + 1 };
  if (ended.role === "driver" && task.driverId === ended.participantId) {
    if (status === "ready" && !changed && !children)
      return { ...next, reviewOf: reply.id };
    return;
  }
  if (
    ended.role !== "reviewer" ||
    ended.participantId !== task.reviewerId ||
    !reviewOf ||
    reviewOf !== ended.triggerId ||
    state.message(reviewOf)?.authorId !== task.driverId ||
    task.driverId === task.reviewerId
  )
    return;
  if (status === "verified" && !changed && !children)
    return { ...next, done: true };
  if (status === "continue" || changed || children) return next;
}
