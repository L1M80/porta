/**
 * Readers for the JSON that Claude Code prints and stores. Its shape changes
 * between versions, so every value counts as unknown until it was checked.
 */

export type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const asRecord = (value: unknown): Json =>
  isRecord(value) ? value : {};

export const asRecords = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

export const asText = (value: unknown): string =>
  typeof value === "string" ? value : "";

export const asTexts = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(asText).filter(Boolean) : [];

export const asNumber = (value: unknown): number =>
  typeof value === "number" ? value : 0;

/** Undefined for a line that is cut off or not an object. */
export function parseLine(line: string): Json | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The content of a message is a list of blocks, or just a text. */
export function contentBlocks({ content }: Json): Json[] {
  return typeof content === "string"
    ? [{ type: "text", text: content }]
    : asRecords(content);
}

export function textOf(blocks: Json[], separator = "\n\n"): string {
  return blocks
    .map(({ text }) => asText(text))
    .filter(Boolean)
    .join(separator);
}
