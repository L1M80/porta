/**
 * What agents do in a discussion when nobody asked them.
 *
 * In an open discussion, Porta offers each agent a turn to join in. Most of
 * these turns come to nothing, and the reader should not have to look at them.
 */

import {
  hasOnlyRead,
  isUnsentOffer,
  listeners,
} from "../../../proxy/src/hub/listeners.js";
import { hasRead } from "../../../proxy/src/hub/thread-state.js";
import type { Discussion, Run, ThreadApproval } from "../contract";
import type { ThreadState } from "./threadState";
import { activeAgents, byStart, isOffer } from "./threadTimeline";

/**
 * The agent may still pass, and has done nothing but read. A run with a hint is
 * different: the discussion can stand still because of what it says.
 */
export function isReadingAlong(
  { activity, drafts }: ThreadState,
  run: Run,
): boolean {
  const steps = activity[run.id] ?? [];
  return (
    isOffer(run) &&
    run.status !== "waiting" &&
    !run.hint &&
    !drafts[run.id] &&
    steps.every(({ item }) => item.kind === "agent_message")
  );
}

/** An offered turn in which nothing happened that the human should know. */
export const cameToNothing = (run: Run, approvals: ThreadApproval[]): boolean =>
  (isOffer(run) && isUnsentOffer(run)) ||
  (hasOnlyRead(run) && !approvals.some(({ runId }) => runId === run.id));

/** What the agents have used up. Only the human can give them more. */
export function usedUp({
  turnsUsed,
  maxTurns,
  tokensUsed,
  tokenBudget = Infinity,
}: Discussion): "turns" | "tokens" | undefined {
  if (turnsUsed >= maxTurns) return "turns";
  return tokensUsed >= tokenBudget ? "tokens" : undefined;
}

/** Whether another agent has its turn next. Nobody works in between. */
export function goesOn({ thread, messages, runs }: ThreadState): boolean {
  const { discussion, participants } = thread;
  if (discussion?.status !== "active" || usedUp(discussion)) return false;
  if (discussion.waiting.length > 0) return true;
  // Older pages come in later, so the runs are not in order.
  const inOrder = Object.values(runs).sort(byStart);
  return (
    !!discussion.open &&
    listeners(activeAgents(participants), messages, inOrder).length > 0
  );
}

/**
 * An agent has spoken to another one, which has not answered. By their IDs. It
 * is what the server begins with when the human lets them discuss, unless a
 * question of an earlier discussion is left over.
 */
export function openQuestion({
  thread,
  messages,
  runs,
}: ThreadState): { from: string; to: string } | undefined {
  const newest = messages.at(-1);
  const agentIds = activeAgents(thread.participants).map(({ id }) => id);
  if (newest?.status !== "complete" || !agentIds.includes(newest.authorId))
    return undefined;
  const hasHeard = (agentId: string) =>
    Object.values(runs).some(
      (turn) =>
        turn.participantId === agentId &&
        turn.status === "completed" &&
        hasRead(turn, newest),
    );
  const to = newest.to.find((id) => agentIds.includes(id) && !hasHeard(id));
  return to ? { from: newest.authorId, to } : undefined;
}
