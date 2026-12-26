/** Shows what Claude Code's tools do as activity items. */

import type {
  ActivityItem,
  DiffLine,
  FileChangeItem,
  FileOperation,
  ItemStatus,
  SubagentItem,
  ToolCategory,
} from "../../contract/index.js";
import { compare, limitDiff, linesOf, patchLines } from "./diffs.js";
import {
  asNumber,
  asRecords,
  asText,
  contentBlocks,
  textOf,
  type Json,
} from "./json.js";
import { limitText, oneLine } from "./text.js";

const MAX_SUMMARY_CHARS = 200;
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);

/** The command a tool gives to a shell. Empty when it gives none. */
export const shellCommand = (tool: string, input: Json): string =>
  SHELL_TOOLS.has(tool) ? asText(input.command) : "";

/** Tools of an MCP server are called "mcp__server__tool". */
export function toolLabel(tool: string): string {
  const [prefix, server, ...name] = tool.split("__");
  return prefix === "mcp" && name.length > 0
    ? `${server}: ${name.join("__")}`
    : tool;
}

// ── Calls ──

export function toolItem(tool: string, input: Json, cwd: string): ActivityItem {
  const command = shellCommand(tool, input);
  if (command) return { kind: "command", command };
  if (tool === "Task" || tool === "Agent") return subagent(input);
  return (
    fileChange(tool, input, cwd) ?? {
      kind: "tool",
      ...describeCall(tool, input, cwd),
    }
  );
}

function subagent(input: Json): SubagentItem {
  const description = asText(input.description);
  return {
    kind: "subagent",
    action: "invoke",
    title: "Subagent",
    description: description || undefined,
    agents: [
      {
        role: description || "Subagent",
        typeName: asText(input.subagent_type) || "general-purpose",
        model: asText(input.model) || undefined,
        details: [
          { label: "Instructions", text: limitText(asText(input.prompt)) },
        ],
      },
    ],
  };
}

const NOTEBOOK_ACTIONS: Record<string, string> = {
  insert: "Insert after cell",
  delete: "Delete cell",
};

/** The change a tool asks for. Undefined when the tool changes no file. */
export function fileChange(
  tool: string,
  input: Json,
  cwd: string,
): FileChangeItem | undefined {
  const change = (
    verb: string,
    operation: FileOperation | undefined,
    path: string,
    diff: DiffLine[],
  ): FileChangeItem => ({
    kind: "file_change",
    description: `${verb} ${pathInProject(path, cwd)}`,
    operation,
    path,
    diff: limitDiff(diff),
  });

  switch (tool) {
    case "Write":
      return change(
        "Write",
        undefined,
        asText(input.file_path),
        linesOf(asText(input.content), "add"),
      );
    case "Edit":
      return change("Edit", "edit", asText(input.file_path), compare(input));
    case "MultiEdit":
      return change(
        "Edit",
        "edit",
        asText(input.file_path),
        asRecords(input.edits).flatMap((edit, index) => [
          { type: "hunk" as const, text: ` Change ${index + 1}` },
          ...compare(edit),
        ]),
      );
    case "NotebookEdit": {
      const action =
        NOTEBOOK_ACTIONS[asText(input.edit_mode)] ?? "Replace cell";
      return change("Edit", "edit", asText(input.notebook_path), [
        { type: "hunk", text: ` ${action} ${asText(input.cell_id)}` },
        ...linesOf(asText(input.new_source), "add"),
      ]);
    }
    default:
      return undefined;
  }
}

function describeCall(
  tool: string,
  input: Json,
  cwd: string,
): { category: ToolCategory; summary: string } {
  const code = (key: string) => codeSpan(asText(input[key]));
  const place = asText(input.path);
  const inPlace =
    place && place !== cwd ? ` in ${codeSpan(pathInProject(place, cwd))}` : "";
  switch (tool) {
    case "Read":
      return {
        category: "read",
        summary: `Read ${codeSpan(pathInProject(asText(input.file_path), cwd))}${lineRange(input)}`,
      };
    case "Grep":
      return {
        category: "search",
        summary: `Searched for ${code("pattern")}${inPlace}`,
      };
    case "Glob":
      return {
        category: "search",
        summary: `Looked for ${code("pattern")}${inPlace}`,
      };
    case "WebFetch":
      return { category: "web", summary: `Opened ${code("url")}` };
    case "WebSearch":
      return {
        category: "web",
        summary: `Searched the web for ${code("query")}`,
      };
    case "Skill":
      return { category: "other", summary: `Used the skill ${code("skill")}` };
    default:
      return {
        category: "other",
        summary: `Used ${codeSpan(toolLabel(tool))}`,
      };
  }
}

function lineRange({ offset, limit }: Json): string {
  const first = asNumber(offset) || 1;
  const count = asNumber(limit);
  if (count) return `, lines ${first} to ${first + count - 1}`;
  return first > 1 ? `, from line ${first}` : "";
}

function pathInProject(path: string, cwd: string): string {
  const separator = path[cwd.length];
  return path.startsWith(cwd) && (separator === "/" || separator === "\\")
    ? path.slice(cwd.length + 1)
    : path;
}

/** Markdown that shows any text unchanged, on one line. */
function codeSpan(text: string): string {
  const shown = oneLine(text, MAX_SUMMARY_CHARS);
  const longest = Math.max(
    0,
    ...(shown.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  const space = longest > 0 ? " " : "";
  return `${fence}${space}${shown || " "}${space}${fence}`;
}

// ── Results ──

/**
 * The item after its tool answered. `block` is what the model got to read,
 * `result` what Claude Code knows about it.
 */
export function withResult(
  item: ActivityItem,
  block: Json,
  result: Json,
): ActivityItem {
  const failed = block.is_error === true;
  const answer = textOf(contentBlocks(block), "\n").replace(
    /<\/?tool_use_error>/g,
    "",
  );
  const status = failed ? "failed" : "done";
  switch (item.kind) {
    case "command":
      return { ...item, status, ...commandResult(answer, failed, result) };
    case "file_change": {
      const patch = patchLines(result.structuredPatch);
      return {
        ...item,
        status,
        operation: item.operation ?? operationOf(result),
        ...(patch.length > 0 ? { diff: limitDiff(patch) } : {}),
      };
    }
    case "subagent":
      return withReport(
        item,
        status,
        textOf(asRecords(result.content)) || answer,
      );
    case "tool":
      return {
        ...item,
        status,
        // The file that was read is on the disk. No need to keep a copy.
        ...(item.category === "read" && !failed
          ? {}
          : { detail: limitText(answer) }),
      };
    default:
      return { ...item, status };
  }
}

function commandResult(
  answer: string,
  failed: boolean,
  { stdout, stderr, returnCodeInterpretation }: Json,
): { output?: string; exitCode?: number } {
  if (failed) {
    const [, code, output] = /^Exit code (\d+)\n?([\s\S]*)$/.exec(answer) ?? [];
    return code
      ? { output: limitText(output), exitCode: Number(code) }
      : { output: limitText(answer) };
  }
  const printed = [asText(stdout), asText(stderr)].filter(Boolean).join("\n");
  return {
    output: limitText(printed) || undefined,
    // Some commands say something with their exit code that is not a failure.
    ...(returnCodeInterpretation ? {} : { exitCode: 0 }),
  };
}

function operationOf({ type }: Json): FileOperation | undefined {
  if (type === "create") return "create";
  return type === "update" ? "edit" : undefined;
}

function withReport(
  item: SubagentItem,
  status: ItemStatus,
  report: string,
): SubagentItem {
  if (!report) return { ...item, status };
  return {
    ...item,
    status,
    agents: item.agents.map((agent) => ({
      ...agent,
      details: [...agent.details, { label: "Report", text: limitText(report) }],
    })),
  };
}

const BACKGROUND_STATUS: Record<string, ItemStatus> = {
  failed: "failed",
  killed: "canceled",
  stopped: "canceled",
};

/** The item after its work in the background ended. */
export function afterBackgroundWork(
  item: ActivityItem,
  notification: Json,
): ActivityItem {
  const status = BACKGROUND_STATUS[asText(notification.status)] ?? "done";
  return { ...item, status };
}

/** True when the tool only started something that goes on, like a workflow. */
export const isInBackground = ({ status }: Json): boolean =>
  status === "async_launched";
