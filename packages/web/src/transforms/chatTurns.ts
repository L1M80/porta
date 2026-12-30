/** A chat with one agent, turn by turn: what was said, and what was done. */

import type { ApprovalRequest } from "../contract";
import type { CardItem, ChatEntry, ChatMessage } from "../types";

/** Everything from a message of the human up to the next one. */
export interface ChatTurn {
  /** Position of its first loaded entry in the whole transcript. */
  start: number;
  /** It begins further up than what is loaded. */
  isCut: boolean;
  /** Missing as well when the agent has begun by itself. */
  question?: ChatMessage;
  /** All that the agent has said and done. */
  entries: ChatEntry[];
  /** How many of them are not for the conversation. */
  steps: number;
}

/** What the agent has asked with this step, as long as nobody has answered. */
export function openRequest(item: CardItem): ApprovalRequest | undefined {
  if (item.kind === "tools" || item.status !== "waiting") return undefined;
  if (item.kind === "approval") return item.request;
  return item.kind === "command" ? item.approval : undefined;
}

/** The human has to answer it, or to know that the turn has ended with it. */
export const isForHuman = (item: CardItem): boolean =>
  item.kind === "error" || (item.kind !== "tools" && item.status === "waiting");

function stepsIn(entry: ChatEntry): number {
  if (entry.role !== "system") return entry.thoughts ? 1 : 0;
  if (entry.item.kind === "tools") return entry.item.calls.length;
  return entry.item.kind === "error" ? 0 : 1;
}

/** `hasMore` says that there are entries above the first one. */
export function toTurns(entries: ChatEntry[], hasMore: boolean): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const entry of entries) {
    const { role, stepIndex: start } = entry;
    if (role === "user") {
      turns.push({ start, isCut: false, question: entry, entries: [], steps: 0 });
      continue;
    }
    if (turns.length === 0) {
      turns.push({ start, isCut: hasMore, entries: [], steps: 0 });
    }
    const turn = turns.at(-1)!;
    turn.entries.push(entry);
    turn.steps += stepsIn(entry);
  }
  return turns;
}

/**
 * The turn with this position in the transcript. The position still leads there
 * when more of the turn comes in, above it or below.
 */
export const turnAt = (
  turns: ChatTurn[],
  position: number,
): ChatTurn | undefined =>
  turns.filter(({ start }) => start <= position).at(-1);
