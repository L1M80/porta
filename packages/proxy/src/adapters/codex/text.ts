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
