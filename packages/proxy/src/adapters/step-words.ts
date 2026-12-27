/** Says what agents did, in the same words for each of them. */

import type {
  FileOperation,
  ToolCategory,
  ToolItem,
} from "../contract/index.js";
import { pathFromUri } from "../file-paths.js";
import { oneLine } from "./text.js";

const MAX_CODE_CHARS = 200;

/** Markdown that shows any text unchanged, on one line. */
export function code(text: string): string {
  const shown = oneLine(text, MAX_CODE_CHARS);
  const longest = Math.max(
    0,
    ...(shown.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  const space = longest > 0 ? " " : "";
  return `${fence}${space}${shown || " "}${space}${fence}`;
}

/** The name of a file or folder. A whole path is too long for a phone. */
export function nameOf(pathOrUri: string): string {
  const path = pathFromUri(pathOrUri) ?? pathOrUri;
  return code(
    path
      .split(/[\\/]+/)
      .filter(Boolean)
      .at(-1) ?? path,
  );
}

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

const searchLine = (what: string, { place, found }: Search): ToolItem =>
  line(
    "search",
    [
      what,
      place ? ` in ${nameOf(place)}` : "",
      found === undefined ? "" : ` — ${amountOf(found, "result")}`,
    ].join(""),
  );

/** The lines for what every agent can do. */
export const toolLine = {
  /** Without `last`, the agent read up to the end of the file. */
  read(path: string, first = 1, last?: number): ToolItem {
    const upTo = last ? `, lines ${first} to ${last}` : "";
    const from = !last && first > 1 ? `, from line ${first}` : "";
    return line("read", `Read ${nameOf(path)}${upTo}${from}`);
  },
  search: (text: string, search: Search = {}): ToolItem =>
    searchLine(`Searched for ${code(text)}`, search),
  findFiles: (pattern: string, search: Search = {}): ToolItem =>
    searchLine(`Looked for files like ${code(pattern)}`, search),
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

const some = (amount: number): string =>
  amount > 1 ? `${amount} subagents` : "a subagent";

export const subagentTitle = {
  started: (amount = 1): string => `Started ${some(amount)}`,
  stopped: (amount = 1): string => `Stopped ${some(amount)}`,
  messaged: (name = some(1)): string => `Sent a message to ${name}`,
  listed: "Listed the subagents",
  /** Anything else. */
  managed: "Managed the subagents",
};
