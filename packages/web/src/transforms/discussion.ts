/**
 * What agents do in a discussion when nobody asked them.
 *
 * In an open discussion, Porta offers each agent a turn to join in. Most of
 * these turns come to nothing, and the reader should not have to look at them.
 */

import {
  bidFor,
  conversation,
  countedConfidence,
  hasOnlyRead,
  highestBid,
  isUnsentOffer,
  listeners,
  nextInRotation,
  volunteers,
  MIN_CONFIDENCE,
} from "../../../proxy/src/hub/listeners.js";
import { hasRead } from "../../../proxy/src/hub/thread-state.js";
import type { Discussion, Participant, Run, ThreadApproval } from "../contract";
import type { ThreadState } from "./threadState";
import { activeAgents, byStart, isOffer } from "./threadTimeline";

/**
 * The agent may still pass, and has done nothing but read. A run with a hint is
 * different: the discussion can stand still because of what it says. And who
 * wants to speak, or was asked with the others, is at work on an answer.
 */
export function isReadingAlong(
  { activity, drafts, messages, runs, thread }: ThreadState,
  run: Run,
): boolean {
  const steps = activity[run.id] ?? [];
  const isAnswering =
    !run.bid &&
    (messages.some(({ id, toAnybody }) => toAnybody && id === run.triggerId) ||
      bidFor(run, Object.values(runs), thread.discussion) !== undefined);
  return (
    (isOffer(run) || !!(run.roundId && run.bid)) &&
    !isAnswering &&
    run.status !== "waiting" &&
    !run.hint &&
    !run.acknowledgement &&
    !drafts[run.id] &&
    steps.every(({ item }) => item.kind === "agent_message")
  );
}

/** The human knows what they stopped, and the agent was not going to answer. */
const isStoppedBid = ({ bid, status, steps }: Run): boolean =>
  !!bid && status === "canceled" && !steps;

/** An offered turn in which nothing happened that the human should know. */
export const cameToNothing = (run: Run, approvals: ThreadApproval[]): boolean =>
  !!run.shelved ||
  (isOffer(run) && isUnsentOffer(run)) ||
  (!!run.roundId &&
    !!run.bid &&
    !run.steps &&
    !approvals.some((a) => a.runId === run.id)) ||
  ((hasOnlyRead(run) || isStoppedBid(run)) &&
    !approvals.some(({ runId }) => runId === run.id));

/**
 * How much the agents want to speak about a message, the highest number first.
 * For example "Codex 0.8 · Claude Code 0.3". Empty when nobody has said so.
 */
export function bidsOn(
  messageId: string,
  runs: Run[],
  people: Map<string, Participant>,
): string {
  // An agent can be asked again about the same message. Its last word counts.
  const latest = new Map<string, { score: number; counted: boolean }>();
  for (const run of runs) {
    if (run.triggerId !== messageId || run.bid?.confidence === undefined)
      continue;
    latest.set(run.participantId, {
      score: run.bid.confidence,
      counted: countedConfidence(run) !== undefined,
    });
  }
  return [...latest]
    .sort(
      ([, a], [, b]) =>
        Number(b.counted) - Number(a.counted) || b.score - a.score,
    )
    .map(([id, { score, counted }]) => {
      // Rounding can turn different bids into an apparent tie, or a yes into zero.
      const number = Number.isInteger(score) ? score.toFixed(1) : String(score);
      const note = counted ? "" : " (not counted)";
      return `${people.get(id)?.name} ${number}${note}`;
    })
    .join(" · ");
}

/** A high bidder may already have had a turn and passed. */
export function allBelowMinimum({
  thread,
  messages,
  runs,
}: ThreadState): boolean {
  const newest = messages.at(-1)?.id;
  const minimum = thread.discussion?.minConfidence ?? MIN_CONFIDENCE;
  const numbers = Object.values(runs).flatMap(({ triggerId, bid, roundId }) =>
    !roundId && triggerId === newest && bid?.confidence !== undefined
      ? [bid.confidence]
      : [],
  );
  return numbers.length > 0 && numbers.every((number) => number < minimum);
}

/** What the agents have used up. Only the human can give them more. */
export function usedUp({
  turnsUsed,
  maxTurns,
  tokensUsed,
  tokenBudget = Infinity,
}: Discussion): "turns" | "tokens" | undefined {
  if (maxTurns !== undefined && turnsUsed >= maxTurns) return "turns";
  return tokensUsed >= tokenBudget ? "tokens" : undefined;
}

/** Whether another agent has its turn next. Nobody works in between. */
export function goesOn({
  thread,
  messages,
  runs,
  tasks,
}: ThreadState): boolean {
  const { discussion, participants } = thread;
  if (discussion?.status !== "active") return false;
  const limit = usedUp(discussion);
  if (limit === "turns" || (limit && (discussion.endsAt || discussion.goal)))
    return false;
  const isUsedUp = limit !== undefined;
  if (
    (discussion.goal && !discussion.restart?.goal) ||
    discussion.waiting.length > 0
  )
    return !isUsedUp;
  if (!discussion.open && !discussion.roundRobin) return false;
  // Older pages come in later, so the runs are not in order.
  const { messages: current, runs: inOrder } = conversation(
    discussion,
    messages,
    Object.values(runs).sort(byStart),
  );
  const agents = volunteers(
    discussion,
    activeAgents(participants),
    current,
    inOrder,
    !!tasks?.some((t) => !t.done && (t.driverId || t.reviewerId)),
  );
  if (discussion.roundRobin)
    return !isUsedUp && !!nextInRotation(agents, current, inOrder);
  // Whoever wants to speak most still does, even when the budget is used up.
  return (
    highestBid(agents, current, inOrder, discussion) !== undefined ||
    (!isUsedUp && listeners(agents, current, inOrder).length > 0)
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
        !turn.bid &&
        hasRead(turn, newest),
    );
  const to = newest.to.find((id) => agentIds.includes(id) && !hasHeard(id));
  return to ? { from: newest.authorId, to } : undefined;
}
