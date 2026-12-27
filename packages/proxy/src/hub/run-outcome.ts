/**
 * How a turn went, for whoever has waited for it. The web app shows it in the
 * thread, and the server puts it into notifications.
 */

import type { Message, Run } from "../contract/index.js";
import { HUMAN_ID } from "./thread-state.js";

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

/** Porta has not asked the agent after all. The notice says why. */
const wasNotNeeded = ({ status, startedAt, notice }: Run): boolean =>
  status === "canceled" && !startedAt && !!notice;

/** The turn that ended last, apart from those that nobody waited for. */
export function lastEnded(messages: Message[], runs: Run[]): Run | undefined {
  const newest = messages.at(-1);
  // The human has asked whoever has something to say, and nobody has answered.
  const isOpen = newest?.authorId === HUMAN_ID && newest.to.length === 0;
  const isAwaited = (run: Run) =>
    !isOffer(run) || (isOpen && run.triggerId === newest.id);
  return runs
    .filter(
      (run) =>
        run.finishedAt &&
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
  if (hasPassed(run)) return `${name} had nothing to add.`;
  return run.replyId ? undefined : `${name} finished without a message.`;
}
