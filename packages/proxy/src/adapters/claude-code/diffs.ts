import type { DiffLine } from "../../contract/index.js";
import { asRecords, asText, type Json } from "./json.js";
import { MAX_OUTPUT_CHARS } from "./text.js";

export function linesOf(text: string, type: DiffLine["type"]): DiffLine[] {
  if (!text) return [];
  return text
    .replace(/\r?\n$/, "")
    .split(/\r?\n/)
    .map((line) => ({ type, text: line }));
}

/** Leaves out nothing, but marks the lines that both sides share. */
export function compare({ old_string, new_string }: Json): DiffLine[] {
  const before = linesOf(asText(old_string), "remove");
  const after = linesOf(asText(new_string), "add");
  const isSame = (a: number, b: number) =>
    before.at(a)?.text === after.at(b)?.text;
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && isSame(start, start)) start++;
  let end = 0;
  while (end < shorter - start && isSame(-1 - end, -1 - end)) end++;
  const shared = (lines: DiffLine[]) =>
    lines.map(({ text }): DiffLine => ({ type: "context", text }));
  return [
    ...shared(before.slice(0, start)),
    ...before.slice(start, before.length - end),
    ...after.slice(start, after.length - end),
    ...shared(before.slice(before.length - end)),
  ];
}

/** The change as Claude Code made it, with line numbers. */
export function patchLines(patch: unknown): DiffLine[] {
  return asRecords(patch).flatMap(
    ({ oldStart, oldLines, newStart, newLines, lines }) => [
      {
        type: "hunk" as const,
        text: ` -${oldStart},${oldLines} +${newStart},${newLines} @@`,
      },
      ...(Array.isArray(lines) ? lines : []).map((line): DiffLine => {
        const text = asText(line);
        const type =
          text[0] === "+" ? "add" : text[0] === "-" ? "remove" : "context";
        return { type, text: text.slice(1) };
      }),
    ],
  );
}

export function limitDiff(lines: DiffLine[]): DiffLine[] {
  let left = MAX_OUTPUT_CHARS;
  const cut = lines.findIndex(({ text }) => (left -= text.length + 1) < 0);
  if (cut < 0) return lines;
  const leftOut = lines.length - cut;
  return [
    ...lines.slice(0, cut),
    {
      type: "hunk",
      text: ` Porta left out ${leftOut} more line${leftOut === 1 ? "" : "s"}`,
    },
  ];
}
