/** Puts messages and the turns without an answer into one order for reading. */

import type { Message, Participant, Run } from "../contract";
import { isUnfinished, type ThreadState } from "./threadState";

export type TimelineEntry =
  | {
      kind: "message";
      message: Message;
      /** The run that wrote it. */
      run?: Run;
      /** Agents in the thread that have not been shown this message. */
      hiddenFrom: Participant[];
    }
  /** A turn that ended without an answer. */
  | { kind: "run"; run: Run };

export const activeAgents = (participants: Participant[]): Participant[] =>
  participants.filter(({ kind, leftAt }) => kind === "agent" && !leftAt);

export const byStart = (a: Run, b: Run) =>
  a.createdAt.localeCompare(b.createdAt);

/** Agents at work. They stand below everything else. */
export const liveRuns = (runs: Record<string, Run>): Run[] =>
  Object.values(runs).filter(isUnfinished).sort(byStart);

/** Nobody asked the agent, and nobody has repeated the turn since. */
export const isOffer = ({ automatic, optional }: Run): boolean =>
  automatic && !!optional;

/** An agent that did not have to answer had nothing to say. */
export const hasPassed = ({ automatic, optional, status, replyId }: Run) =>
  (automatic || !!optional) && status === "completed" && !replyId;

/** Porta has not asked the agent after all. The notice says why. */
const wasNotNeeded = ({ status, startedAt, notice }: Run): boolean =>
  status === "canceled" && !startedAt && !!notice;

/** The turn that ended last, apart from those that nobody waited for. */
export function lastEnded({ messages, runs }: ThreadState): Run | undefined {
  const newest = messages.at(-1);
  // The human has asked whoever has something to say, and nobody has answered.
  const isOpen = newest?.authorId === "human" && newest.to.length === 0;
  const isAwaited = (run: Run) =>
    !isOffer(run) || (isOpen && run.triggerId === newest.id);
  return Object.values(runs)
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

export function toTimeline(
  messages: Message[],
  runs: Run[],
  participants: Participant[],
): TimelineEntry[] {
  const agents = activeAgents(participants);
  const answered = new Map(
    runs.flatMap((run) => (run.replyId ? [[run.replyId, run] as const] : [])),
  );

  const entries: TimelineEntry[] = messages.map((message) => ({
    kind: "message",
    message,
    run: answered.get(message.id),
    hiddenFrom: agents.filter((agent) => !knows(agent, message)),
  }));

  // A turn without an answer stands where it ended.
  const shown = new Set(messages.map(({ id }) => id));
  for (const run of runs.filter((run) => !isUnfinished(run)).sort(byStart)) {
    if (!run.finishedAt || (run.replyId && shown.has(run.replyId))) continue;
    const { finishedAt } = run;
    const after = lastIndexOf(entries, (entry) =>
      entry.kind === "message"
        ? !entry.message.native && entry.message.createdAt <= finishedAt
        : (entry.run.finishedAt ?? "") <= finishedAt,
    );
    entries.splice(after + 1, 0, { kind: "run", run });
  }
  return entries;
}

function knows(agent: Participant, message: Message): boolean {
  return (
    message.authorId === agent.id ||
    message.native?.participantId === agent.id ||
    message.audience.includes(agent.id)
  );
}

function lastIndexOf<T>(entries: T[], matches: (entry: T) => boolean): number {
  for (let index = entries.length - 1; index >= 0; index--) {
    if (matches(entries[index])) return index;
  }
  return -1;
}
