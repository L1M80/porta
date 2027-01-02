/**
 * Who speaks next in an open discussion: who has something to read, and who of
 * them wants to speak most. The web app uses this as well, to tell whether the
 * agents go on by themselves.
 */

import type {
  Discussion,
  Message,
  Participant,
  Run,
} from "../contract/index.js";
import {
  hasRead,
  HUMAN_ID,
  isOwnMessage,
  isUnfinished,
} from "./thread-state.js";
import { taskFor } from "./follow-up.js";
import { driverOf } from "../access-options.js";

const latestRequest = (messages: Message[], through = Infinity) =>
  messages.filter((m) => m.authorId === HUMAN_ID && m.seq <= through).at(-1);

/** A recovered reply can be newer than the first post after startup, but
 * belongs to the work that was already running before it. */
export function conversation(
  discussion: Discussion,
  messages: Message[],
  runs: Run[],
): { messages: Message[]; runs: Run[] } {
  const { restart, resumeOfferId } = discussion;
  // Intervening chat must not replace a winning bid from before restart.
  if (resumeOfferId) {
    const offer = messages.find((m) => m.id === resumeOfferId);
    if (!offer) return { messages: [], runs: [] };
    // A resumed rotation still needs the ballot that selected its speakers.
    const request = latestRequest(messages, offer.seq);
    if (request?.volunteers && request !== offer)
      return { messages: [request, offer], runs };
    return {
      messages: [offer],
      runs: runs.filter((r) => r.triggerId === resumeOfferId),
    };
  }
  if (!restart) return { messages, runs };
  const old = new Set(
    runs
      .filter(
        (r) => r.startedSeq !== undefined && r.startedSeq <= restart.through,
      )
      .map((r) => r.id),
  );
  // Saving an edited goal appends a human-authored record, not a chat
  // message. Never bid on it, even after a real conversation has started.
  const fresh = messages.filter(
    (m) =>
      m.seq > restart.through &&
      (m.authorId === HUMAN_ID
        ? !m.native && !!m.clientMessageId
        : !!m.runId && !old.has(m.runId)),
  );
  return {
    messages: fresh.some((m) => m.authorId === HUMAN_ID) ? fresh : [],
    runs,
  };
}

export const hasHeldWork = ({ restart }: Discussion) =>
  !!(restart?.goal || restart?.waiting.length || restart?.offerId);

/** A deadline is advisory until it passes. An unknown reset lasts until
 * the user resumes or the participant succeeds on a direct request. */
export function quotaOf(discussion: Discussion, id: string) {
  const limit = discussion.quota?.[id];
  return limit?.resetAt && Date.parse(limit.resetAt) <= Date.now()
    ? undefined
    : limit;
}

/** Filter before bidding, not after a model has already read the thread.
 * Explicit requests, review and verification have their own dispatch paths. */
export function volunteers(
  discussion: Discussion,
  team: Participant[],
  messages: Message[],
  runs: Run[],
  assigned: boolean,
) {
  const available = team.filter((p) => !quotaOf(discussion, p.id));
  const last = messages.at(-1);
  if (!last) return [];
  const request = latestRequest(messages);
  if (request?.volunteers) {
    // The ballot replaces bidding, not rotation. Only actual speakers
    // join the rotation, and only on replies belonging to this round.
    if (!discussion.roundRobin || request.taskId || last.taskId) return [];
    const speakers = new Set<string>();
    const replies = new Set<string>();
    for (const run of runs) {
      if (run.bid) continue;
      const slot = run.roundId === request.id;
      if (slot && isUnfinished(run)) return [];
      if (!run.replyId || run.status !== "completed" || run.stopRequestedAt)
        continue;
      if (slot) speakers.add(run.participantId);
      if (slot || (run.automatic && replies.has(run.triggerId)))
        replies.add(run.replyId);
    }
    if (!replies.has(last.id)) return [];
    return available.filter((p) => speakers.has(p.id));
  }
  const driver = driverOf(team);
  if (last.taskId) {
    if (!last.toAnybody) return [];
    const byId = new Map(messages.map((m) => [m.id, m]));
    const worker = runs
      .filter(
        (r) => !r.bid && taskFor(r, byId.get(r.triggerId)) === last.taskId,
      )
      .at(-1);
    return available.filter((p) => p.id === worker?.participantId);
  }
  if (!driver && !assigned) return available;
  // A directed conversation already has its speakers. Merely seeing
  // their progress does not constitute a request to review it.
  if (request?.to.length || request?.taskId) return [];
  if (!driver) return available;
  return available.filter((p) => p.id === driver.id);
}

const WENT_WRONG: ReadonlySet<Run["status"]> = new Set([
  "failed",
  "canceled",
  "interrupted",
]);
/** What an agent has to say at least to speak, unless the human chose a number. */
export const MIN_CONFIDENCE = 0.3;

/** Older servers only recorded that a stopped vote finished after Stop. */
export const countedConfidence = (run: Run) =>
  run.bid?.ignored || (run.roundId && run.stopRequestedAt)
    ? undefined
    : run.bid?.confidence;

/** A restart or "New messages only" deferred this offer before delivery. */
export const isUnsentOffer = ({
  optional,
  startedAt,
  shelved,
  error,
}: Run): boolean =>
  !!optional && !startedAt && (!!shelved || error?.code === "server_stopped");

/** Nobody asked the agent, and it had nothing to say. The thread hides that. */
export const hasOnlyRead = ({
  automatic,
  roundId,
  optional,
  status,
  replyId,
  steps,
}: Run): boolean =>
  (automatic || !!roundId) &&
  !!optional &&
  status === "completed" &&
  !replyId &&
  !steps;

/** Whether an agent has said that it wants to speak. */
const wantsToSpeak = (
  { bid, roundId }: Run,
  { minConfidence = MIN_CONFIDENCE }: Partial<Discussion> = {},
): boolean =>
  !roundId && bid?.confidence !== undefined && bid.confidence >= minConfidence;

/** Where an agent has said that it wants to speak about the message of a turn. */
export const bidFor = (
  { participantId, triggerId }: Run,
  runs: Run[],
  discussion: Discussion | undefined,
): Run | undefined =>
  runs.find(
    (run) =>
      run.participantId === participantId &&
      wantsToSpeak(run, discussion) &&
      run.messageIds.includes(triggerId),
  );

/** Place of an agent's last turn. It is -1 when there was none. */
const lastTurnOf = (id: string, turns: Run[]): number =>
  turns.map(({ participantId }) => participantId).lastIndexOf(id);

/** Whoever was quiet longest is first. To say how much one wants to speak does not count. */
const byLastTurn = (turns: Run[]) => {
  const spoken = turns.filter(({ bid }) => !bid);
  return (a: { participantId: string }, b: { participantId: string }) =>
    lastTurnOf(a.participantId, spoken) - lastTurnOf(b.participantId, spoken);
};

/** The newest message of somebody else that an agent may read. */
export const newestFor = (
  id: string,
  messages: Message[],
): Message | undefined =>
  messages
    .filter(
      (message) => message.audience.includes(id) && !isOwnMessage(message, id),
    )
    .at(-1);

/**
 * The agent that wants to speak most, among those that have said so about the
 * newest message they may read, and had no turn since. `runs` are in the order
 * in which they were made.
 */
export function highestBid(
  agents: Participant[],
  messages: Message[],
  runs: Run[],
  discussion: Discussion,
): Discussion["waiting"][number] | undefined {
  const turns = runs.filter((run) => !isUnsentOffer(run));
  const byQuiet = byLastTurn(turns);
  return agents
    .flatMap(({ id: participantId }) => {
      const last = turns[lastTurnOf(participantId, turns)];
      const newest = newestFor(participantId, messages);
      if (!last || !newest || !wantsToSpeak(last, discussion)) return [];
      const confidence = last.bid!.confidence!;
      return hasRead(last, newest)
        ? [{ participantId, messageId: newest.id, confidence }]
        : [];
    })
    .sort((a, b) => b.confidence - a.confidence || byQuiet(a, b))
    .at(0);
}

/**
 * The agents that were never given the newest message they may read. Whoever
 * was quiet longest is first. `runs` are in the order in which they were made.
 */
export function listeners(
  agents: Participant[],
  messages: Message[],
  runs: Run[],
): Discussion["waiting"] {
  const turns = runs.filter((run) => !isUnsentOffer(run));
  /** What the human wrote last, and everything after it. */
  let current = new Set<string>();
  for (const { id, authorId } of messages) {
    if (authorId === HUMAN_ID) current = new Set();
    current.add(id);
  }

  return agents
    .flatMap(({ id: participantId }) => {
      const last = turns[lastTurnOf(participantId, turns)];
      // Another turn would most likely go wrong as well. The others can go on.
      if (last && WENT_WRONG.has(last.status) && current.has(last.triggerId))
        return [];
      const newest = newestFor(participantId, messages);
      const hadItsTurn = turns.some(
        (turn) =>
          turn.participantId === participantId &&
          newest !== undefined &&
          (hasRead(turn, newest) ||
            turn.steers?.some((s) => s.messageId === newest.id)),
      );
      return newest && !hadItsTurn
        ? [{ participantId, messageId: newest.id }]
        : [];
    })
    .sort(byLastTurn(turns));
}

/** Offer the next unread turn in join order. Once everyone passes, rest. */
export function nextInRotation(
  agents: Participant[],
  messages: Message[],
  runs: Run[],
  busy?: ReadonlySet<string>,
) {
  const last = messages.at(-1);
  if (!last || last.status !== "complete") return undefined;
  // A slow speaker can release the floor to new questions, but the next
  // speaker in this rotation must see their answer (or wait for a pass).
  if (
    runs.some(
      (r) =>
        r.automatic && !r.bid && r.triggerId === last.id && isUnfinished(r),
    )
  )
    return undefined;
  const candidates = listeners(agents, messages, runs);
  const index = agents.findIndex((agent) => agent.id === last.authorId);
  for (let offset = 1; offset <= agents.length; offset++) {
    const agent = agents[(index + offset) % agents.length];
    if (busy?.has(agent.id)) continue;
    const turn = candidates.find(
      (t) => t.participantId === agent.id && t.messageId === last.id,
    );
    if (turn) return turn;
  }
  return undefined;
}
