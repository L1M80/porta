/** Shows what Claude Code's tools do as activity items. */

import type {
  ActivityItem,
  DiffLine,
  FileChangeItem,
  FileOperation,
  ItemStatus,
  SubagentItem,
  ToolItem,
} from "../../contract/index.js";
import {
  code,
  fileWord,
  line,
  SUBAGENT,
  subagentTitle,
  toolLine,
} from "../step-words.js";
import { limitDiff, limitText } from "../text.js";
import { compare, linesOf, patchLines } from "./diffs.js";
import {
  asNumber,
  asRecord,
  asRecords,
  asText,
  contentBlocks,
  textOf,
  type Json,
} from "./json.js";

const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);

/** The command a tool gives to a shell. Empty when it gives none. */
export const shellCommand = (tool: string, input: Json): string =>
  SHELL_TOOLS.has(tool) ? asText(input.command) : "";

/** Tools of an MCP server are called "mcp__server__tool". */
function nameParts(tool: string): { name: string; server?: string } {
  const [prefix, server, ...name] = tool.split("__");
  return prefix === "mcp" && name.length > 0
    ? { name: name.join("__"), server }
    : { name: tool };
}

export function toolLabel(tool: string): string {
  const { name, server } = nameParts(tool);
  return server ? `${server}: ${name}` : name;
}

// ── Calls ──

/** The human sees a question itself. The other one looks up its own tools. */
const NOT_SHOWN = new Set(["AskUserQuestion", "ToolSearch"]);

/** What a call shows until it has a result. Undefined when that is nothing. */
export function startedItem(call: Json): ActivityItem | undefined {
  const tool = asText(call.name);
  if (NOT_SHOWN.has(tool)) return undefined;
  return { ...toolItem(tool, asRecord(call.input)), status: "running" };
}

function toolItem(tool: string, input: Json): ActivityItem {
  const command = shellCommand(tool, input);
  if (command) return { kind: "command", command };
  if (tool === "Task" || tool === "Agent") return subagent(input);
  return fileChange(tool, input) ?? otherCall(tool, input);
}

function subagent(input: Json): SubagentItem {
  const description = asText(input.description);
  return {
    kind: "subagent",
    action: "invoke",
    title: subagentTitle.invoke(),
    description: description || undefined,
    agents: [
      {
        role: description || SUBAGENT,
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
): FileChangeItem | undefined {
  const change = (
    path: unknown,
    diff: DiffLine[],
    operation?: FileOperation,
  ): FileChangeItem => ({
    kind: "file_change",
    description: fileWord(operation),
    operation,
    path: asText(path),
    diff: limitDiff(diff),
  });

  switch (tool) {
    case "Write":
      // Only its result tells whether the file is a new one.
      return change(input.file_path, linesOf(asText(input.content), "add"));
    case "Edit":
      return change(input.file_path, compare(input), "edit");
    case "MultiEdit": {
      const diff = asRecords(input.edits).flatMap((edit, index) => [
        { type: "hunk" as const, text: ` Change ${index + 1}` },
        ...compare(edit),
      ]);
      return change(input.file_path, diff, "edit");
    }
    case "NotebookEdit": {
      const action =
        NOTEBOOK_ACTIONS[asText(input.edit_mode)] ?? "Replace cell";
      const diff: DiffLine[] = [
        { type: "hunk", text: ` ${action} ${asText(input.cell_id)}` },
        ...linesOf(asText(input.new_source), "add"),
      ];
      return change(input.notebook_path, diff, "edit");
    }
    default:
      return undefined;
  }
}

function otherCall(tool: string, input: Json): ToolItem {
  const text = (key: string) => asText(input[key]);
  switch (tool) {
    case "Read": {
      const first = asNumber(input.offset) || 1;
      const amount = asNumber(input.limit);
      const last = amount ? first + amount - 1 : undefined;
      return toolLine.read(text("file_path"), first, last);
    }
    case "Grep":
      return toolLine.search(text("pattern"), { place: text("path") });
    case "Glob":
      return toolLine.findFiles(text("pattern"), { place: text("path") });
    case "WebFetch":
      return toolLine.open(text("url"));
    case "WebSearch":
      return toolLine.searchWeb(text("query"));
    case "Skill":
      return line("other", `Used the skill ${code(text("skill"))}`);
    default: {
      const { name, server } = nameParts(tool);
      return toolLine.use(name, server);
    }
  }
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
      const operation = item.operation ?? operationOf(result);
      const patch = patchLines(result.structuredPatch);
      return {
        ...item,
        status,
        description: fileWord(operation),
        operation,
        ...(patch.length > 0 ? { diff: limitDiff(patch) } : {}),
      };
    }
    case "subagent":
      return withReport(
        item,
        status,
        textOf(asRecords(result.content)) || answer,
      );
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
