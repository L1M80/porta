/**
 * Small files that Porta keeps in its data folder. Only their owner can read
 * them, and a crash leaves the old content or the new one, never half of it.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseJson, type Parser } from "./parse.js";

/**
 * Undefined when there is no such file. Throws when it cannot be used, and then
 * nobody may overwrite it.
 *
 * @param afterwards What the human has to do once they have deleted the file.
 */
export function readDataFile<T>(
  file: string,
  parse: Parser<T>,
  afterwards: string,
): T | undefined {
  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch (err) {
    const { code, message } = err as NodeJS.ErrnoException;
    if (code === "ENOENT") return undefined;
    throw new Error(`Porta cannot read ${file}: ${message}.`);
  }
  try {
    return parse(parseJson(content, "file"), "file");
  } catch (err) {
    throw new Error(
      `Porta cannot read ${file}: ${(err as Error).message}. Repair the file, or delete it and ${afterwards}.`,
    );
  }
}

export function writeDataFile(file: string, content: object): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const draft = `${file}.tmp`;
  writeFileSync(draft, `${JSON.stringify(content, null, 2)}\n`, {
    mode: 0o600,
    flush: true,
  });
  renameSync(draft, file);
}
