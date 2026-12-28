/** Says what agents did, in the same words for each of them. */

import type {
  FileOperation,
  ToolCategory,
  ToolItem,
} from "../contract/index.js";
import { pathFromUri } from "../file-paths.js";
import { oneLine } from "./text.js";

/** Markdown that shows any text unchanged, on one line. */
export function code(text: string): string {
  const shown = oneLine(text);
  const longest = Math.max(
    0,
    ...(shown.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  const space = longest > 0 ? " " : "";
  return `${fence}${space}${shown || " "}${space}${fence}`;
}

/** The same as plain text. Each of these characters can have a meaning. */
export const plain = (text: string): string =>
  oneLine(text).replace(/[!-/:-@[-`{-~]/g, "\\$&");

const bold = (text: string): string => `**${plain(text)}**`;

/** The last part of a path. All of it is too long for a phone. */
const lastPart = (pathOrUri: string): string =>
  (pathFromUri(pathOrUri) ?? pathOrUri)
    .split(/[\\/]+/)
    .filter(Boolean)
    .at(-1) ?? "";

export const fileName = (pathOrUri: string): string =>
  bold(lastPart(pathOrUri) || "unknown");

/** For example "3 results". */
export const amountOf = (amount: number, thing: string): string =>
  `${amount.toLocaleString("en-US")} ${thing}${amount === 1 ? "" : "s"}`;

// ── Tools ──

export const line = (category: ToolCategory, summary: string): ToolItem => ({
  kind: "tool",
  category,
  summary,
});

interface Search {
  /** Path or file URI of the folder, or of the only file. */
  place?: string;
  /** How many there were. Leave it out as long as nobody knows. */
  found?: number;
}

/** What comes after a search or a folder. Empty as long as nobody knows it. */
const foundIn = (found: number | undefined, thing: string): string =>
  found === undefined ? "" : ` — ${amountOf(found, thing)}`;

const searchLine = (what: string, { place, found }: Search): ToolItem =>
  line(
    "search",
    `${what}${place ? ` in ${fileName(place)}` : ""}${foundIn(found, "result")}`,
  );

/** The lines for what every agent can do. */
export const toolLine = {
  /** Without `last`, the agent read up to the end of the file. */
  read(path: string, first = 1, last?: number): ToolItem {
    const isPart = first > 1 || last !== undefined;
    const range = isPart ? ` #L${first}-${last ?? ""}` : "";
    return line("read", `Viewed ${fileName(path)}${range}`);
  },
  list: (path: string, found?: number): ToolItem =>
    line(
      "list",
      `Listed ${bold(`${lastPart(path)}/`)}${foundIn(found, "item")}`,
    ),
  search: (text: string, search: Search = {}): ToolItem =>
    searchLine(`Searched ${code(text)}`, search),
  findFiles: (pattern: string, search: Search = {}): ToolItem =>
    searchLine(`Find ${code(pattern)}`, search),
  searchWeb: (query?: string): ToolItem =>
    line("web", `Searched the web${query ? ` for ${code(query)}` : ""}`),
  open: (address: string): ToolItem => line("web", `Opened ${code(address)}`),
  /** Any other tool. Some come from an MCP server. */
  use: (tool: string, server?: string): ToolItem =>
    line("other", `Used ${code(tool)}${server ? ` from ${code(server)}` : ""}`),
};

// ── Files ──

const FILE_WORDS: Record<FileOperation, string> = {
  create: "Created",
  edit: "Edited",
  delete: "Deleted",
  move: "Moved",
};

export const fileWord = (operation?: FileOperation): string =>
  operation ? FILE_WORDS[operation] : "Changed";

// ── Subagents ──

/** Stands for one without a name. */
export const SUBAGENT = "Subagent";

export const subagentTitle = {
  invoke: (amount = 1): string =>
    amount === 1 ? "Subagent Invoked" : `${amount} Subagents Invoked`,
  message: (name = SUBAGENT): string => `Message to ${name}`,
  list: "List Subagents",
  stop: "Stop Subagents",
  /** Anything else. */
  manage: "Manage Subagents",
};
