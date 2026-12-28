import { oneLine } from "../text.js";
import { linesBackwards } from "./backward-lines.js";
import { additionOf, promptOf } from "./entries.js";
import { asRecord, contentBlocks, parseLine, textOf } from "./json.js";

const CHARS_AROUND_MATCH = 80;

const MESSAGES = ["user", "assistant", "queued_command"].map((type) =>
  Buffer.from(`"type":"${type}"`),
);
const TOOL_RESULT = Buffer.from('"type":"tool_result"');

/**
 * Looks for a text in what the human and the agent wrote. Tool output and
 * Claude Code's own entries repeat too much to be useful.
 */
export class TextSearch {
  /** The time was up before everything was read. */
  isCutShort = false;
  private readonly pattern: RegExp;
  /** Finds candidates before they are parsed, which takes most of the time. */
  private readonly storedPattern: RegExp;

  constructor(
    text: string,
    private readonly deadline: number,
  ) {
    this.pattern = ignoringCase(text);
    this.storedPattern = ignoringCase(JSON.stringify(text).slice(1, -1));
  }

  /** The text around the newest match. Finds nothing once the time is up. */
  async findIn(path: string): Promise<string | undefined> {
    if (this.isCutShort) return undefined;
    for await (const lines of linesBackwards(path)) {
      for (const line of lines) {
        const snippet = this.snippetOf(line);
        if (snippet) return snippet;
      }
      if (Date.now() >= this.deadline) {
        this.isCutShort = true;
        return undefined;
      }
    }
    return undefined;
  }

  private snippetOf(line: Buffer): string | undefined {
    if (!MESSAGES.some((type) => line.includes(type))) return undefined;
    if (line.includes(TOOL_RESULT)) return undefined;
    const stored = line.toString("utf8");
    const entry = this.storedPattern.test(stored)
      ? parseLine(stored)
      : undefined;
    if (!entry || entry.isSidechain) return undefined;

    const text =
      entry.type === "assistant"
        ? textOf(contentBlocks(asRecord(entry.message)))
        : ((promptOf(entry) ?? additionOf(entry))?.text ?? "");
    const match = this.pattern.exec(text);
    if (!match) return undefined;
    const start = Math.max(0, match.index - CHARS_AROUND_MATCH);
    const end = match.index + match[0].length + CHARS_AROUND_MATCH;
    const part = oneLine(text.slice(start, end), end - start);
    return `${start > 0 ? "…" : ""}${part}${end < text.length ? "…" : ""}`;
  }
}

const ignoringCase = (text: string) =>
  new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
