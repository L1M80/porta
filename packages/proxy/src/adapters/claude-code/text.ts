/** Output that is kept for one tool call. */
export const MAX_OUTPUT_CHARS = 20_000;

/** Keeps both ends, because errors often come last. */
export function limitText(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  const half = MAX_OUTPUT_CHARS / 2;
  const leftOut = (text.length - MAX_OUTPUT_CHARS).toLocaleString("en-US");
  return `${text.slice(0, half)}\n\n[Porta left out ${leftOut} characters]\n\n${text.slice(-half)}`;
}

export function oneLine(text: string, maxChars: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > maxChars
    ? `${line.slice(0, maxChars - 1).trimEnd()}…`
    : line;
}
