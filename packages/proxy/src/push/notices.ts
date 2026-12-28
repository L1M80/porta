/** The notifications that go to phones, and which page they open. */

import { createHash } from "node:crypto";
import type { ApprovalRequest, ProjectRef } from "../contract/index.js";
import { outcomeOf } from "../hub/run-outcome.js";
import type { ThreadHub, ThreadNews } from "../hub/thread-hub.js";
import type { Notice } from "./notifier.js";
import { askedWords, finishedWords } from "./words.js";

/** In the address, which is part of a message of at most 4 KB. */
const MAX_PROJECT_CHARS = 100;

/** A thread, or a one-to-one chat. */
export interface Conversation {
  id: string;
  /** The rest is missing when nobody can say what it is right now. */
  title?: string;
  project?: ProjectRef;
}

export function threadNotice(news: ThreadNews): Notice {
  const { thread } = news;
  const nameOf = (id: string) =>
    thread.participants.find((participant) => participant.id === id)?.name ??
    "";
  if (news.type === "asked") {
    const { id, participantId, request } = news.approval;
    // The agents number their requests on their own, so these can be the same.
    return askedNotice(thread, { ...request, id }, nameOf(participantId));
  }
  const { run, reply } = news;
  const name = nameOf(run.participantId);
  return finishedNotice(thread, outcomeOf(run, name) ?? reply?.text, name);
}

/** The human can be faster than a notice that has to wait for its way out. */
export function isStillNews(
  news: ThreadNews,
  hub: Pick<ThreadHub, "snapshot">,
): boolean {
  try {
    const { runs, approvals } = hub.snapshot(news.thread.id, 1);
    if (news.type === "finished") return runs.every((run) => run.finishedAt);
    return approvals.some(
      ({ id, status }) => id === news.approval.id && status === "pending",
    );
  } catch {
    return false; // The thread is gone.
  }
}

/** @param agent Who asks, in a thread. */
export const askedNotice = (
  conversation: Conversation,
  request: ApprovalRequest,
  agent?: string,
): Notice => ({
  ...askedWords(request, agent),
  // Antigravity's IDs hold the whole question.
  tag: `porta:${conversation.id}:${digestOf(request.id)}`,
  path: pathTo(conversation),
});

/**
 * @param ending What the agent has said last, or what went wrong.
 * @param agent Who was the last to work, in a thread.
 */
export const finishedNotice = (
  conversation: Conversation,
  ending?: string,
  agent?: string,
): Notice => ({
  ...finishedWords(conversation.title, ending, agent),
  tag: `porta:${conversation.id}:run-finished`,
  path: pathTo(conversation),
});

const digestOf = (id: string) =>
  createHash("sha256").update(id).digest("hex").slice(0, 16);

/** The web app has the same addresses. It opens the page without a name, too. */
function pathTo({ id, project }: Conversation): string {
  const { name = "" } = project ?? {};
  const isUsable = name !== "" && name.length <= MAX_PROJECT_CHARS;
  return [isUsable ? name : "unknown", id].map(encodeURIComponent).join("/");
}
