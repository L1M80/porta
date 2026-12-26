/** A log can have many megabytes. Nobody reads more than this in a thread. */
export const MAX_TEXT = 20_000;

/** Leaves out the middle of a long text and says so. */
export function limitText(text: string): string {
  const left = text.length - MAX_TEXT;
  if (left <= 0) return text;
  // The end tells how it went, so most of the room goes there.
  const start = text.slice(0, MAX_TEXT / 4);
  const end = text.slice((-MAX_TEXT * 3) / 4);
  return `${start}\n… ${left.toLocaleString("en")} characters left out …\n${end}`;
}

/**
 * Codex runs everything as `/bin/bash -lc '…'`. Returns the part a person
 * wants to read, or the whole command when that part is not exactly one word.
 */
export function withoutShell(command: string): string {
  const script = /^\S*\/(?:bash|zsh|sh) -l?c ([\s\S]+)$/.exec(command)?.[1];
  if (!script) return command;
  const pieces =
    script.match(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"|[^\s'"\\]+/g) ?? [];
  if (pieces.join("") !== script) return command;
  return pieces
    .map((piece) => {
      if (piece.startsWith("'")) return piece.slice(1, -1);
      if (piece.startsWith('"'))
        return piece.slice(1, -1).replace(/\\([$`"\\])/g, "$1");
      return piece;
    })
    .join("");
}
