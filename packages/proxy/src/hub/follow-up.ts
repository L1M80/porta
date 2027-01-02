/** Delivery belongs to a participant, not to the message as a whole. */
import type { Message, Run } from "../contract/index.js";
import { HUMAN_ID, type ThreadState } from "./thread-state.js";

export type Steer = NonNullable<Run["steers"]>[number];

/** A task conversation can continue without taking another reservation.
 * A whole-goal checkpoint can also follow the last task's answer. */
export const taskFor = (run: Run, trigger?: Message) =>
  run.taskId ?? (run.goalStep ? undefined : trigger?.taskId);

/** Use the same policy at composition time and at dispatch. Whoever can
 * steer a known worker, but must not inject input into unrelated jobs. */
export function followUpTargets(
  runs: Run[],
  messages: readonly Message[],
  recipients: string[],
  taskId?: string,
  anybody?: boolean,
  driverId?: string,
) {
  const queued = new Set(
    runs.filter((r) => r.status === "queued").map((r) => r.participantId),
  );
  const targets = runs
    .filter(
      (r) =>
        recipients.includes(r.participantId) &&
        !r.bid &&
        !r.stopRequestedAt &&
        (r.status === "running" || r.status === "waiting"),
    )
    .map((run) => ({
      run,
      scope: taskFor(
        run,
        messages.find((m) => m.id === run.triggerId),
      ),
      canSteer: !!run.canSteer && !queued.has(run.participantId),
    }));
  if (taskId) return targets.filter((t) => t.scope === taskId);
  if (!anybody) return targets;
  if (driverId) return targets.filter((t) => t.run.participantId === driverId);
  const tasks = targets.filter((t) => t.scope);
  if (!tasks.length) return targets;
  return new Set(tasks.map((t) => t.scope)).size === 1 ? tasks : [];
}

/** Recording a refusal and queueing the question must be one transaction. */
export function settleSteer(
  run: Run,
  update: Steer,
  received: boolean | undefined,
): Run {
  const steers = (run.steers ?? []).flatMap((entry): Steer[] => {
    if (entry.promptId !== update.promptId) return [entry];
    if (received === false) return [];
    return [
      {
        ...entry,
        status: received ? "accepted" : "unknown",
        ...(update.started ? { started: true } : {}),
      },
    ];
  });
  return {
    ...run,
    steers,
    canSteer: received === true && run.canSteer,
    messageIds:
      received && !run.messageIds.includes(update.messageId)
        ? [...run.messageIds, update.messageId]
        : run.messageIds,
  };
}

/** Do not use unreadBy: a request already queued for later is not in it. */
export function missedQuestions(state: ThreadState, run: Run): string[] {
  const { startedSeq } = run;
  if (!startedSeq || run.bid) return [];
  const addressed = new Set(run.messageIds);
  return state.messages
    .filter(
      (m) =>
        m.seq > startedSeq &&
        m.authorId === HUMAN_ID &&
        !m.native &&
        !m.volunteers &&
        (!m.taskId ||
          m.taskId === taskFor(run, state.message(run.triggerId))) &&
        (m.to.includes(run.participantId) || m.toAnybody) &&
        m.audience.includes(run.participantId) &&
        !addressed.has(m.id),
    )
    .map((m) => m.id);
}

/** An interrupted link is not evidence that a correction was refused. */
export function withoutLiveInput(run: Run): Run {
  const { canSteer: _canSteer, steers, ...rest } = run;
  if (!steers?.length) return rest;
  return {
    ...rest,
    steers: steers.map((s) =>
      s.status === "sending" ? { ...s, status: "unknown" } : s,
    ),
  };
}
