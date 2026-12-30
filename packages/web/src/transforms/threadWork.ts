/** Finds the turns of a thread in which there is work to look at. */

import type { Run, ThreadApproval } from "../contract";
import { cameToNothing, isReadingAlong } from "./discussion";
import { isUnfinished, type ThreadState } from "./threadState";
import { byStart } from "./threadTimeline";

/** Whether the conversation leads to the steps of a turn that is over. */
export const hasWork = (run: Run, approvals: ThreadApproval[]): boolean =>
  !!run.steps || approvals.some(({ runId }) => runId === run.id);

/**
 * The newest turn first. As in the conversation, a turn that came to nothing is
 * left out, but not the one that is open.
 */
export function turnsWithWork(state: ThreadState, openId?: string): Run[] {
  const approvals = Object.values(state.approvals);
  const isListed = (run: Run) =>
    isUnfinished(run)
      ? !isReadingAlong(state, run)
      : hasWork(run, approvals) && !cameToNothing(run, approvals);
  return Object.values(state.runs)
    .filter((run) => run.id === openId || isListed(run))
    .sort(byStart)
    .reverse();
}

/** The turn to look at first: whoever works right now, or else the last one. */
export function currentTurn(state: ThreadState): string | undefined {
  const turns = turnsWithWork(state);
  const live = turns.filter(isUnfinished);
  const atWork = live.find(({ status }) => status !== "queued");
  return (atWork ?? live[0] ?? turns[0])?.id;
}
