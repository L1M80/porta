/**
 * Compares an agent's own session with the thread.
 *
 * A session can go on in the agent's own client while a thread follows it.
 * Those turns are copied into the thread. The human wrote their prompts, and
 * no other agent sees them until the human shares them.
 */

import { createHash } from "node:crypto";
import type { SessionTurn } from "../adapters/types.js";
import type {
  Attachment,
  MessageImage,
  Participant,
  Run,
  ThreadEventBody,
} from "../contract/index.js";
import { answerIn, questionIn } from "./prompt.js";
import { HUMAN_ID, promptIdOf, type ThreadState } from "./thread-state.js";

/** The run behind a turn, when Porta started it. */
function runBehind(runs: Run[], turn: SessionTurn): Run | undefined {
  return runs.find(
    (run) =>
      run.nativeTurnId === turn.id ||
      run.steers?.some(
        ({ promptId }) => promptId === turn.id || promptId === turn.promptId,
      ) ||
      (turn.promptId !== undefined && turn.promptId === promptIdOf(run)),
  );
}

/** Index of the oldest turn that the thread already covers, or -1. */
export function oldestKnownTurn(
  state: ThreadState,
  participant: Participant,
  turns: SessionTurn[],
): number {
  const runs = state.runsOf(participant.id);
  const covered = new Set([participant.agent?.joinedAfterTurn]);
  for (const { native } of state.messages) {
    if (native?.participantId === participant.id) covered.add(native.turnId);
  }
  return turns.findIndex(
    (turn) => covered.has(turn.id) || runBehind(runs, turn) !== undefined,
  );
}

/**
 * The turns that belong into the thread, whether it has them already or not. A
 * turn can be missing between others, when it ended while Porta was already
 * asking the agent. What comes before the oldest known one is private, or older
 * than the thread. So is what the agent did while it was not in the thread.
 */
function turnsForThread(
  state: ThreadState,
  participant: Participant,
  turns: SessionTurn[],
): SessionTurn[] {
  const runs = state.runsOf(participant.id);
  const { joinedAt, agent } = participant;
  const joinedAfterTurn = agent?.joinedAfterTurn;
  const oldest = oldestKnownTurn(state, participant, turns);
  const joined = turns.findIndex(({ id }) => id === joinedAfterTurn);
  // The human can undo turns in the agent's own client, and with them the one
  // that marks where the thread begins. Then the time has to tell.
  const isUnmarked =
    joined < 0 &&
    joinedAfterTurn !== undefined &&
    (oldest < 0 || state.hasReturned(participant.id));
  return turns
    .slice(joined < 0 ? Math.max(0, oldest) : joined + 1)
    .filter(
      (turn) =>
        turn.status !== "running" &&
        !(isUnmarked && !(turn.startedAt && turn.startedAt >= joinedAt)) &&
        !runBehind(runs, turn),
    );
}

type Role = "prompt" | "answer";

/** The same turn always gets the same ID, so reading it twice adds nothing. */
const messageId = (participant: Participant, turn: SessionTurn, role: Role) =>
  `m_${createHash("sha256")
    .update(JSON.stringify([participant.id, turn.id, role]))
    .digest("hex")
    .slice(0, 20)}`;

/** Whether a message that the thread will get has pictures left to read. */
export const lacksImages = (
  state: ThreadState,
  participant: Participant,
  turns: SessionTurn[],
): boolean =>
  turnsForThread(state, participant, turns).some(
    (turn) =>
      questionIn(turn).missingImages > 0 &&
      !state.message(messageId(participant, turn, "prompt")),
  );

/** Stores pictures. The result lacks those that Porta cannot take. */
export type KeepImages = (images: Attachment[]) => MessageImage[];

/** Events that add what the thread does not have yet. */
export function importTurns(
  state: ThreadState,
  participant: Participant,
  turns: SessionTurn[],
  keepImages: KeepImages,
): ThreadEventBody[] {
  const save = (turn: SessionTurn, role: Role): ThreadEventBody[] => {
    const isPrompt = role === "prompt";
    const { prompt, images, missingImages } = questionIn(turn);
    const text = isPrompt ? prompt : answerIn(turn);
    const pictures = isPrompt ? images.length + missingImages : 0;
    if (!text.trim() && pictures === 0) return [];
    const id = messageId(participant, turn, role);
    const status =
      isPrompt || turn.status === "completed" ? "complete" : "interrupted";
    const known = state.message(id);
    if (known?.text === text && known.status === status) return [];
    const kept = known?.images ?? (isPrompt ? keepImages(images) : []);
    const missing = known?.missingImages ?? pictures - kept.length;
    return [
      {
        type: "message.saved",
        message: {
          id,
          seq: known?.seq ?? 0,
          authorId: isPrompt ? HUMAN_ID : participant.id,
          text,
          ...(kept.length > 0 ? { images: kept } : {}),
          ...(missing > 0 ? { missingImages: missing } : {}),
          createdAt: turn.startedAt ?? new Date().toISOString(),
          to: isPrompt ? [participant.id] : [],
          audience: known?.audience ?? [],
          status,
          native: { participantId: participant.id, turnId: turn.id },
        },
      },
    ];
  };
  return turnsForThread(state, participant, turns).flatMap((turn) => [
    ...save(turn, "prompt"),
    ...save(turn, "answer"),
  ]);
}

/**
 * Runs that Porta gave up on, although the agent finished them later. Their
 * answers are shared, so the turn has to be the very one of the run.
 */
export function finishedAfterAll(
  state: ThreadState,
  participantId: string,
  turns: SessionTurn[],
): { run: Run; turn: SessionTurn }[] {
  const runs = state
    .runsOf(participantId)
    .filter(({ status }) => status === "interrupted" || status === "failed");
  return turns.flatMap((turn) => {
    const run = turn.status === "completed" ? runBehind(runs, turn) : undefined;
    const { nativeTurnId = turn.id } = run ?? {};
    return run && nativeTurnId === turn.id
      ? [{ run: { ...run, nativeTurnId }, turn }]
      : [];
  });
}
