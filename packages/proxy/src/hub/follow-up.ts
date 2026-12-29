/** Delivery belongs to a participant, not to the message as a whole. */
import type { Run } from "../contract/index.js";
import { HUMAN_ID, type ThreadState } from "./thread-state.js";

export type Steer = NonNullable<Run["steers"]>[number];

/**
 * Apply the same policy at composition time and again when the post arrives.
 * A newer message must not jump over one already queued for that agent.
 */
export function followUpTargets(runs: Run[], recipients: string[]) {
  const queued = new Set(
    runs.filter((r) => r.status === "queued").map((r) => r.participantId),
  );
  return runs
    .filter(
      (r) =>
        recipients.includes(r.participantId) &&
        !r.bid &&
        !r.stopRequestedAt &&
        (r.status === "running" || r.status === "waiting"),
    )
    .map((run) => ({
      run,
      canSteer: !!run.canSteer && !queued.has(run.participantId),
    }));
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
    return [{ ...entry, status: received ? "accepted" : "unknown" }];
  });
  return {
    ...run,
    steers,
    canSteer: received === true && run.canSteer,
    messageIds: received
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
