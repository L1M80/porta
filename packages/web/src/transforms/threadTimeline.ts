/** Puts messages and the turns without an answer into one order for reading. */

import type { Message, Participant, Run } from "../contract";
import { isUnfinished } from "./threadState";

export { isOffer, outcomeOf } from "../../../proxy/src/hub/run-outcome.js";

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
    // Tasks and pinned results can link runs whose exchange is on an older page.
    if (
      (run.taskId || run.replyId || run.steps) &&
      !shown.has(run.triggerId) &&
      !shown.has(run.replyId ?? "")
    )
      continue;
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
