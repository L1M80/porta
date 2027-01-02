import type { Message, Participant, Run } from "../contract";
import { isUnfinished } from "./threadState";

/** An agent taking input is not proof that the requested change was made. */
export function deliveryNotes(
  runs: Run[],
  people: Map<string, Participant>,
  messages: Map<string, Message>,
) {
  const notes = new Map<string, string[]>();
  const open = new Map<string, string[]>();
  for (const message of messages.values())
    for (const runId of message.liveFor ?? [])
      open.set(runId, [...(open.get(runId) ?? []), message.id]);
  for (const run of runs) {
    const name = people.get(run.participantId)?.name;
    if (!name || run.bid) continue;
    const note = (id: string, text: string) =>
      notes.set(id, [...(notes.get(id) ?? []), `${name}: ${text}`]);
    // A declined open update waits as context, never as a queued assignment.
    if (!run.canSteer)
      for (const id of open.get(run.id) ?? [])
        if (!run.steers?.some((s) => s.messageId === id))
          note(id, "not received live");
    for (const steer of run.steers ?? []) {
      note(
        steer.messageId,
        steer.status === "sending"
          ? "sending update…"
          : steer.status === "unknown"
            ? "delivery uncertain — check before resending"
            : steer.started
              ? "picked up during work"
              : "update accepted",
      );
    }
    if (run.automatic || !isUnfinished(run)) continue;
    const status =
      run.status === "queued"
        ? run.continueAfter
          ? "waiting for stop"
          : "queued"
        : run.nativeTurnId
          ? "received"
          : "starting…";
    for (const id of run.messageIds) {
      const message = messages.get(id);
      // Never label a remark read for context as a new request.
      if (
        message &&
        !message.native &&
        message.to.includes(run.participantId) &&
        people.get(message.authorId)?.kind === "human" &&
        !run.steers?.some((s) => s.messageId === id)
      )
        note(id, status);
    }
  }
  return notes;
}
