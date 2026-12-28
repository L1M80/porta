/** Finds out whom a message speaks to: by mention, or by quoting them. */

import type { Message, MessageReply, Participant } from "../contract/index.js";

/** Shorter quotes match too many messages to mean one of them. */
const MIN_QUOTE_CHARS = 12;

/**
 * Text the author wrote as prose. Code and quotes mention nobody. An agent can
 * repeat one character without end, so no expression may try it again and again.
 */
function prose(text: string): string {
  return text
    .replace(
      /^(`{3,}(?!`)|~{3,}(?!~))[^\n]*\n[\s\S]*?(^\1[^\n]*$|$(?![\s\S]))/gm,
      "",
    )
    .replace(/`[^`\n]*`/g, "")
    .replace(/^[ \t]*>.*$/gm, "");
}

/** Participants mentioned as `@handle`, each once, in order of appearance. */
export function findMentions(
  text: string,
  participants: Participant[],
): Participant[] {
  const byHandle = new Map(
    participants.map((p) => [p.handle.toLowerCase(), p]),
  );
  const found = new Set<Participant>();
  for (const [, handle] of prose(text).matchAll(/(?<![\w@./-])@([\w-]+)/g)) {
    const participant = byHandle.get(handle.toLowerCase().replace(/-+$/, ""));
    if (participant) found.add(participant);
  }
  return [...found];
}

const normalize = (text: string) =>
  text
    .replace(/[*_`~#>[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/**
 * Finds the message whose words a text begins by quoting. The newest match
 * wins, because later messages often repeat earlier ones.
 */
export function findQuotedMessage(
  text: string,
  candidates: Message[],
): MessageReply | undefined {
  const lines = text.trimStart().split("\n");
  const end = lines.findIndex((line) => !line.trimStart().startsWith(">"));
  const quoted = (end < 0 ? lines : lines.slice(0, end))
    .map((line) => line.trimStart().replace(/^>\s?/, ""))
    .join("\n")
    .trim();
  const wanted = normalize(quoted)
    .replace(/(\.{3}|…)$/, "")
    .trim();
  if (wanted.length < MIN_QUOTE_CHARS) return undefined;

  const match = [...candidates]
    .reverse()
    .find((message) => normalize(message.text).includes(wanted));
  return match && { messageId: match.id, quote: quoted };
}
