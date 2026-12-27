/** What notifications say, and which page they open. */

import { createHash } from "node:crypto";
import type { ApprovalRequest, ProjectRef } from "../contract/index.js";
import { outcomeOf } from "../hub/run-outcome.js";
import type { ThreadHub, ThreadNews } from "../hub/thread-hub.js";
import type { Notice } from "./notifier.js";

// A push service takes no more than 4 KB. Beyond that, nothing would arrive, so
// every part of a notice has a limit.
const MAX_CHARS = 180;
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
    return askedNotice(thread, nameOf(participantId), { ...request, id });
  }
  const { run, reply } = news;
  const name = nameOf(run.participantId);
  return finishedNotice(thread, name, outcomeOf(run, name) ?? reply?.text);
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

export const askedNotice = (
  conversation: Conversation,
  agentName: string,
  request: ApprovalRequest,
): Notice => ({
  title: preview(`${agentName} needs your answer`),
  body: preview(whatIsAsked(request)),
  // Antigravity's IDs hold the whole question.
  tag: `porta:${conversation.id}:${digestOf(request.id)}`,
  path: pathTo(conversation),
});

function whatIsAsked(request: ApprovalRequest): string {
  const { questions, subject, title, options } = request;
  if (questions?.[0]?.text) return questions[0].text;
  const what = subject?.replace(/^file:\/\//, "") || title.replace(/:$/, "");
  // There is no button for it in Porta. The card there says the same.
  const where = "Answer this in the agent's own app.";
  return options.length > 0 ? what : `${what}: ${where}`;
}

/** `ending` is what the agent has said last, or what went wrong. */
export const finishedNotice = (
  conversation: Conversation,
  agentName: string,
  ending = "",
): Notice => ({
  title: preview([agentName, conversation.title].filter(Boolean).join(" · ")),
  body: preview(ending) || `${agentName} finished without a message.`,
  tag: `porta:${conversation.id}:finished`,
  path: pathTo(conversation),
});

function preview(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= MAX_CHARS) return line;
  // The cut can go through the middle of an emoji.
  const start = line.slice(0, MAX_CHARS - 1).replace(/[\ud800-\udbff]$/, "");
  return `${start}…`;
}

const digestOf = (id: string) =>
  createHash("sha256").update(id).digest("hex").slice(0, 16);

/** The web app has the same addresses. It opens the page without a name, too. */
function pathTo({ id, project }: Conversation): string {
  const { name = "" } = project ?? {};
  const isUsable = name !== "" && name.length <= MAX_PROJECT_CHARS;
  return [isUsable ? name : "unknown", id].map(encodeURIComponent).join("/");
}
