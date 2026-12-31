/**
 * How a turn went, for whoever has waited for it. The web app shows it in the
 * thread, and the server puts it into notifications.
 */

import type { Message, Run } from "../contract/index.js";

/** Nobody asked the agent, and nobody has repeated the turn since. */
export const isOffer = ({ automatic, optional }: Run): boolean =>
  automatic && !!optional;

/** An agent that did not have to answer had nothing to say. */
export const hasPassed = ({
  automatic,
  optional,
  status,
  replyId,
}: Run): boolean =>
  (automatic || !!optional) && status === "completed" && !replyId;

/** An unsent turn that was superseded or put on hold. */
const wasNotNeeded = ({ status, startedAt, notice, shelved }: Run): boolean =>
  status === "canceled" && !startedAt && (!!notice || !!shelved);

/** The turn that ended last, apart from those that nobody waited for. */
export function lastEnded(messages: Message[], runs: Run[]): Run | undefined {
  const newest = messages.at(-1);
  // The human has asked whoever has something to say, and nobody has answered.
  const isAwaited = (run: Run) =>
    !isOffer(run) || (newest?.toAnybody && run.triggerId === newest.id);
  return runs
    .filter(
      (run) =>
        run.finishedAt &&
        !(run.roundId && run.bid) &&
        !hasPassed(run) &&
        !wasNotNeeded(run) &&
        (run.replyId || run.status === "canceled" || isAwaited(run)),
    )
    .sort((a, b) => a.finishedAt!.localeCompare(b.finishedAt!))
    .at(-1);
}

/** Says how a turn ended, unless it simply ended with an answer. */
export function outcomeOf(run: Run, name: string): string | undefined {
  if (run.error?.code === "session_not_found") {
    return `${run.error.message} To go on, remove ${name} from this thread and invite it again.`;
  }
  if (run.error) return run.error.message;
  if (wasNotNeeded(run)) return undefined;
  if (run.status === "canceled") return `You stopped ${name}.`;
  if (run.status !== "completed") return `${name} did not finish.`;
  if (run.bid) return `${name} said how much it wants to speak.`;
  if (hasPassed(run)) return `${name} had nothing to add.`;
  return run.replyId ? undefined : `${name} finished without a message.`;
}
