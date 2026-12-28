/** Keeps what agents write short enough for a thread. */

import type { DiffLine } from "../contract/index.js";

/** Nobody reads more output, or more changed lines, of one step than this. */
export const MAX_CHARS = 20_000;

/** Keeps both ends, because errors often come last. */
export function limitText(text: string): string {
  const leftOut = text.length - MAX_CHARS;
  if (leftOut <= 0) return text;
  const half = MAX_CHARS / 2;
  const note = `[Porta left out ${leftOut.toLocaleString("en-US")} characters]`;
  return `${text.slice(0, half)}\n\n${note}\n\n${text.slice(-half)}`;
}

export function limitDiff(lines: DiffLine[]): DiffLine[] {
  let room = MAX_CHARS;
  const end = lines.findIndex(({ text }) => (room -= text.length + 1) < 0);
  if (end < 0) return lines;
  const note = ` Porta left out ${(lines.length - end).toLocaleString("en-US")} lines`;
  return [...lines.slice(0, end), { type: "hunk", text: note }];
}

const DIFF_PREFIX: Record<DiffLine["type"], string> = {
  context: "  ",
  add: "+ ",
  remove: "- ",
  hunk: "@@",
};

/** For a request, which shows a change as plain text. */
export const diffText = (lines: DiffLine[]): string =>
  lines.map(({ type, text }) => DIFF_PREFIX[type] + text).join("\n");

export function oneLine(text: string, maxChars = Infinity): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > maxChars
    ? `${line.slice(0, maxChars - 1).trimEnd()}…`
    : line;
}
