/** Finds out whom a message speaks to: by mention, or by quoting them. */

import type { Message, MessageReply, Participant } from "../contract/index.js";

export const HUMAN_HANDLE = "you";

/** The same name and handle before the first message as after joining. */
export function participantName(
  { name, handle }: Pick<Participant, "name" | "handle">,
  others: Pick<Participant, "handle">[],
) {
  const taken = new Set([HUMAN_HANDLE, ...others.map((p) => p.handle)]);
  let number = 1;
  let next = handle;
  while (taken.has(next)) next = `${handle}-${++number}`;
  return { name: number === 1 ? name : `${name} ${number}`, handle: next };
}

/** Shorter quotes match too many messages to mean one of them. */
const MIN_QUOTE_CHARS = 12;

/** Agents sometimes style an addressee as `@handle`. Longer code spans can
 * themselves contain literal examples of that syntax. Pair equal-length
 * delimiters up front so unmatched runs never rescan the rest of the reply. */
function agentProse(text: string): string {
  type Span = { start: number; width: number; end?: number };
  const spans: Span[] = [];
  const last = new Map<number, Span>();
  for (const match of text.matchAll(/`+|\n(?=[ \t]*\r?\n)/g)) {
    if (match[0] === "\n") {
      last.clear(); // An unmatched delimiter cannot consume another paragraph.
      continue;
    }
    const span = { start: match.index, width: match[0].length };
    const previous = last.get(span.width);
    if (previous) previous.end = span.start;
    last.set(span.width, span);
    spans.push(span);
  }
  const parts: string[] = [];
  let from = 0;
  for (const { start, width, end } of spans) {
    if (start < from || end === undefined) continue;
    const before = text.slice(from, start);
    parts.push(before);
    from = end + width;
    if (width !== 1) continue;
    const body = text.slice(start + width, end);
    if (!/^@[\w-]+$/.test(body)) continue;
    // A label and literal value alone, e.g. "Example: `@handle`".
    if (
      /[:：][ \t]*$/.test(before) &&
      /^[.。]?[ \t]*(?:[\r\n]|$)/.test(text.slice(from))
    )
      continue;
    parts.push(body);
  }
  return parts.join("") + text.slice(from);
}

/** Keep the scan linear even for long runs of the same character. */
function prose(
  text: string,
  mode: "human" | "agent" | "offsets" = "human",
): string {
  const omit = (part: string) =>
    mode === "offsets" ? " ".repeat(part.length) : "";
  const outsideBlocks = text.replace(
    /^(`{3,}(?!`)|~{3,}(?!~))[^\n]*\n[\s\S]*?(^\1[^\n]*$|$(?![\s\S]))/gm,
    omit,
  );
  const quotes = /^[ \t]*>.*$/gm;
  if (mode === "agent") return agentProse(outsideBlocks.replace(quotes, omit));
  return outsideBlocks.replace(/`[^`\n]*`/g, omit).replace(quotes, omit);
}

const MENTION = /(?<![\w@./-])@([\w-]*)/g;
const AT_END = new RegExp(`${MENTION.source}$`);
const handleOf = (word: string) => word.toLowerCase().replace(/(?<!-)-+$/, "");

/** Handle being written at the caret, including the empty one just after @. */
export function mentionBefore(prefix: string): string | undefined {
  if (!AT_END.test(prefix)) return;
  const plain = prose(prefix);
  // The closing backtick may still be ahead of the caret, or not typed yet.
  if (plain.lastIndexOf("`") > plain.lastIndexOf("\n")) return;
  const match = AT_END.exec(plain);
  if (match && prefix.endsWith(match[0])) return match[1].toLowerCase();
}

/**
 * When invitations change the numbering, keep the draft addressed to the
 * same sessions. Replace all numbers at once, never inside a quote or code.
 */
export function renumberMentions(
  text: string,
  changes: ReadonlyMap<string, string>,
) {
  const visible = prose(text, "offsets");
  return text.replace(MENTION, (token, word: string, at: number) => {
    const handle = handleOf(word);
    const next = changes.get(handle);
    return next && visible[at] === "@"
      ? `@${next}${word.slice(handle.length)}`
      : token;
  });
}

/** Participants mentioned as `@handle`, each once, in order of appearance. */
export function findMentions(
  text: string,
  participants: Participant[],
  author: "human" | "agent" = "human",
): Participant[] {
  const byHandle = new Map(
    participants.map((p) => [p.handle.toLowerCase(), p]),
  );
  const found = new Set<Participant>();
  for (const [, handle] of prose(text, author).matchAll(MENTION)) {
    if (!handle) continue;
    const participant = byHandle.get(handleOf(handle));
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
