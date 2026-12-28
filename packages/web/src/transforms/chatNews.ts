/** What somebody wants to hear about an open chat while they do not look at it. */

import {
  lastEnded,
  outcomeOf,
} from "../../../proxy/src/hub/run-outcome.js";
import {
  askedWords,
  finishedWords,
  type Words,
} from "../../../proxy/src/push/words.js";
import type { ApprovalRequest, TranscriptItem } from "../contract";
import type { ThreadState } from "./threadState";

export interface ChatNews {
  /** What waits for the human. */
  requests: { id: string; words: Words }[];
  /** What to say once nobody is at work any more, unless nobody has to know. */
  finished?: Words;
  /**
   * The turn that it is about, in a thread. If it was over before, there is
   * nothing to say: agents can have a turn and add nothing.
   */
  finishedId?: string;
}

/** A chat with Antigravity alone. */
export function newsOfChat(items: TranscriptItem[], title: string): ChatNews {
  return {
    requests: items.flatMap((item) => {
      const request = openRequest(item);
      return request ? [{ id: request.id, words: askedWords(request) }] : [];
    }),
    finished: finishedWords(title, lastWords(items)),
  };
}

function openRequest(item: TranscriptItem): ApprovalRequest | undefined {
  if (item.status !== "waiting") return undefined;
  if (item.kind === "approval") return item.request;
  return item.kind === "command" ? item.approval : undefined;
}

/** What the agent has said last, or what went wrong after that. */
function lastWords(items: TranscriptItem[]): string | undefined {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.kind === "error") return item.message;
    if (item.kind !== "agent_message") continue;
    const words = item.error ?? item.text;
    if (words.trim()) return words;
  }
  return undefined;
}

export function newsOfThread({
  thread,
  messages,
  runs,
  approvals,
}: ThreadState): ChatNews {
  const nameOf = (id: string) =>
    thread.participants.find((person) => person.id === id)?.name ?? "";
  const requests = Object.values(approvals)
    .filter(({ status }) => status === "pending")
    .map(({ id, participantId, request }) => ({
      id,
      words: askedWords(request, nameOf(participantId)),
    }));
  const run = lastEnded(messages, Object.values(runs));
  // The human knows about the turns that they stopped.
  if (!run || run.status === "canceled") return { requests };
  const name = nameOf(run.participantId);
  const reply = messages.find(({ id }) => id === run.replyId);
  const ending = outcomeOf(run, name) ?? reply?.text;
  return {
    requests,
    finished: finishedWords(thread.title, ending, name),
    finishedId: run.id,
  };
}
