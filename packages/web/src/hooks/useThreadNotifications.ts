import { useEffect, useRef } from "react";
import { goesOn } from "../transforms/discussion";
import type { ThreadState } from "../transforms/threadState";
import { lastEnded, liveRuns, outcomeOf } from "../transforms/threadTimeline";
import { showBrowserNotification } from "../utils/browserNotifications";

interface Snapshot {
  working: boolean;
  pending: Set<string>;
  /** When each turn had ended, as of when nobody worked any more. */
  ended: Map<string, string | undefined>;
}

const preview = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 180 ? `${line.slice(0, 179)}…` : line;
};

/** Tells the human when an agent asks something, and when all have finished. */
export function useThreadNotifications(
  state: ThreadState | null,
  enabled: boolean,
): void {
  const before = useRef<Snapshot>(undefined);

  useEffect(() => {
    if (!state) return;
    const { thread, runs, approvals, messages } = state;
    const nameOf = (id: string) =>
      thread.participants.find((person) => person.id === id)?.name ?? "";
    const pending = Object.values(approvals).filter(
      ({ status }) => status === "pending",
    );
    const working = goesOn(state) || liveRuns(runs).length > 0;
    const run = lastEnded(state);
    const last = before.current;
    before.current = {
      working,
      pending: new Set(pending.map(({ id }) => id)),
      ended:
        working && last
          ? last.ended
          : new Map(
              Object.values(runs).map(({ id, finishedAt }) => [id, finishedAt]),
            ),
    };
    if (!last || !enabled) return;

    for (const { id, participantId, request } of pending) {
      if (last.pending.has(id)) continue;
      showBrowserNotification({
        title: `${nameOf(participantId)} needs your answer`,
        body: preview(
          request.questions?.[0]?.text || request.subject || request.title,
        ),
        tag: `porta:${thread.id}:${id}`,
      });
    }
    if (!last.working || working) return;
    // The human knows about the turns that they stopped.
    if (!run || run.status === "canceled") return;
    // A turn can end twice, when its machine was away in between.
    if (last.ended.get(run.id) === run.finishedAt) return;
    const name = nameOf(run.participantId);
    const answer = messages.find(({ id }) => id === run.replyId);
    showBrowserNotification({
      title: `${thread.title}: ${name}`,
      body: preview(outcomeOf(run, name) ?? answer?.text ?? ""),
      tag: `porta:${thread.id}:finished`,
    });
  }, [state, enabled]);
}
