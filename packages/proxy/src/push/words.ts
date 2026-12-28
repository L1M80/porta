/**
 * What notifications say. The server sends them to phones. On a computer, the
 * page of the chat shows them, in the same words.
 */

import type { ApprovalRequest } from "../contract/index.js";

export interface Words {
  title: string;
  body: string;
}

/** A chat with one agent speaks as the app. In a thread, each agent does. */
const APP = "Porta";

const MAX_TITLE_CHARS = 180;
const MAX_REQUEST_CHARS = 120;
const MAX_REPLY_CHARS = 180;

export function askedWords(request: ApprovalRequest, who = APP): Words {
  const say = (what: string, body: string): Words => ({
    title: truncate(`${who} needs ${what}`, MAX_TITLE_CHARS),
    body: truncate(body, MAX_REQUEST_CHARS),
  });
  const { kind, title, subject, options, questions } = request;
  const about = subject?.replace(/^file:\/\//, "") || title.replace(/:$/, "");
  if (!options.some(({ intent }) => intent === "allow"))
    return say("your answer", questions?.[0]?.text || about);
  if (kind === "file_access") return say("file access", about);
  const isEmptyCommand = kind === "command" && !subject;
  return say("approval", isEmptyCommand ? "Approve or reject a command." : about);
}

/**
 * @param chat The title of the chat, if anybody knows it.
 * @param ending What the agent has said last, or what went wrong.
 */
export const finishedWords = (
  chat?: string,
  ending = "",
  who = APP,
): Words => ({
  title: truncate(`${who} job finished`, MAX_TITLE_CHARS),
  body: truncate(
    ending.replace(/\s+/g, " ").trim() ||
      `${chat || "The current session"} is now idle.`,
    MAX_REPLY_CHARS,
  ),
});

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  // The cut can go through the middle of an emoji.
  const start = text.slice(0, maxChars - 1).replace(/[\ud800-\udbff]$/, "");
  return `${start}...`;
}
