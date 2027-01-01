/** One ballot per ordered group request, separate from automatic discussion. */
import type { Message, PostMessageRequest, Run } from "../contract/index.js";
import { findMentions } from "./addressing.js";
import { countedConfidence, quotaOf } from "./listeners.js";
import type { ThreadState } from "./thread-state.js";

/** A Volunteers speaking slot, not a vote or a spontaneous discussion turn. */
export const volunteerRound = (run?: Run) =>
  run?.optional && !run.bid ? run.roundId : undefined;

/** Never put a vote in front of a correction, or wait for a busy session to vote. */
export function voters(
  state: ThreadState,
  message: Message,
  request: PostMessageRequest,
): Set<string> {
  const { to } = message;
  if (request.parallel || request.followUp || to.length < 2) return new Set();
  const agents = state.agents();
  if (
    !message.volunteers &&
    (to.length !== agents.length ||
      (!request.to && findMentions(request.text, agents).length))
  )
    return new Set();
  const busy = new Set(state.unfinishedRuns().map((r) => r.participantId));
  const ready = to.filter((id) => !busy.has(id));
  // Even the last free agent must opt in.
  if (message.volunteers)
    return new Set(
      ready.filter((id) => !state.discussion || !quotaOf(state.discussion, id)),
    );
  return new Set(ready.length > 1 ? ready : []);
}

/**
 * An Everyone speaker can give up the floor and keep working. Volunteers
 * hold it until they finish. Missing scores go last for Everyone only.
 */
export function waitingForFloor(
  state: ThreadState,
  pending: Run[],
  position: (run: Run) => "waiting" | "speaking" | "released",
): Set<string> {
  const waiting = new Set<string>();
  const rounds = new Map<string, Run[]>();
  for (const run of pending) {
    if (!run.roundId || run.bid || position(run) === "released") continue;
    const answers = rounds.get(run.roundId) ?? [];
    answers.push(run);
    rounds.set(run.roundId, answers);
    waiting.add(run.id);
  }
  if (!rounds.size) return waiting;

  const votes = new Map<string, Map<string, Run>>();
  for (const run of state.runs.values()) {
    if (!run.roundId || !rounds.has(run.roundId) || !run.bid) continue;
    const round = votes.get(run.roundId) ?? new Map<string, Run>();
    round.set(run.participantId, run);
    votes.set(run.roundId, round);
  }
  for (const [id, answers] of rounds) {
    // A late result cannot displace somebody who already has the floor.
    if (answers.some((r) => position(r) === "speaking")) continue;
    const round = votes.get(id)!;
    if (
      [...round.values()].some(
        (r) => !r.finishedAt && position(r) !== "released",
      )
    )
      continue;
    let winner: Run | undefined;
    let best = -Infinity;
    // Ballots are created in recipient order. Optional answers, on the
    // other hand, are queued in the order the ballots come back.
    const candidates = new Map(answers.map((r) => [r.participantId, r]));
    for (const vote of round.values()) {
      const answer = candidates.get(vote.participantId);
      // We can move on while a timed-out vote is stopping. Its own
      // session must still be free before it takes another request.
      if (!answer || !vote.finishedAt) continue;
      const score = countedConfidence(vote) ?? -1;
      if (score > best) {
        winner = answer;
        best = score;
      }
    }
    if (winner) waiting.delete(winner.id);
  }
  return waiting;
}
