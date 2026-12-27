/**
 * Who is offered a turn in an open discussion. The web app uses this as well,
 * to tell whether the agents go on by themselves.
 */

import type {
  Discussion,
  Message,
  Participant,
  Run,
} from "../contract/index.js";
import { hasRead, HUMAN_ID, isOwnMessage } from "./thread-state.js";

const WENT_WRONG: ReadonlySet<Run["status"]> = new Set([
  "failed",
  "canceled",
  "interrupted",
]);

/** Porta stopped before it offered this turn, so the agent never had it. */
export const isUnsentOffer = ({ optional, startedAt, error }: Run): boolean =>
  !!optional && !startedAt && error?.code === "server_stopped";

/** Nobody asked the agent, and it had nothing to say. The thread hides that. */
export const hasOnlyRead = ({
  automatic,
  optional,
  status,
  replyId,
  steps,
}: Run): boolean =>
  automatic && !!optional && status === "completed" && !replyId && !steps;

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
  const lastTurnOf = (id: string) =>
    turns.map(({ participantId }) => participantId).lastIndexOf(id);
  /** What the human wrote last, and everything after it. */
  let current = new Set<string>();
  for (const { id, authorId } of messages) {
    if (authorId === HUMAN_ID) current = new Set();
    current.add(id);
  }

  return agents
    .flatMap(({ id: participantId }) => {
      const last = turns[lastTurnOf(participantId)];
      // Another turn would most likely go wrong as well. The others can go on.
      if (last && WENT_WRONG.has(last.status) && current.has(last.triggerId))
        return [];
      const newest = messages
        .filter(
          (message) =>
            message.audience.includes(participantId) &&
            !isOwnMessage(message, participantId),
        )
        .at(-1);
      const hadItsTurn = turns.some(
        (turn) =>
          turn.participantId === participantId &&
          newest !== undefined &&
          hasRead(turn, newest),
      );
      return newest && !hadItsTurn
        ? [{ participantId, messageId: newest.id }]
        : [];
    })
    .sort((a, b) => lastTurnOf(a.participantId) - lastTurnOf(b.participantId));
}
