/** Turns Antigravity's native steps into Porta's transcript items. */

import type {
  Attachment,
  DiffLine,
  FileOperation,
  ItemStatus,
  ToolCategory,
  TranscriptItem,
} from "../../contract/index.js";
import { approvalFromStep, commandApproval } from "./approvals.js";
import {
  WAITING,
  isPlannerResponse,
  isSubagentMarker,
  toolSummary,
  type NativeStep,
  type NativeToolCall,
} from "./steps.js";
import { INVOKE_TOOL, subagentItem } from "./subagents.js";

const STATUSES = new Map<string | undefined, ItemStatus>([
  ["CORTEX_STEP_STATUS_QUEUED", "queued"],
  ["CORTEX_STEP_STATUS_PENDING", "pending"],
  ["CORTEX_STEP_STATUS_GENERATING", "generating"],
  ["CORTEX_STEP_STATUS_RUNNING", "running"],
  [WAITING, "waiting"],
  ["CORTEX_STEP_STATUS_DONE", "done"],
  ["CORTEX_STEP_STATUS_ERROR", "failed"],
  ["CORTEX_STEP_STATUS_CANCELED", "canceled"],
  ["CORTEX_STEP_STATUS_INTERRUPTED", "interrupted"],
  ["CORTEX_STEP_STATUS_INVALID", "invalid"],
]);

const FILE_OPERATIONS = new Map<string | undefined, FileOperation>([
  ["write_to_file", "create"],
  ["replace_file_content", "edit"],
  ["multi_replace_file_content", "edit"],
]);

const DIFF_LINE_TYPES = new Map<string | undefined, DiffLine["type"]>([
  ["UNIFIED_DIFF_LINE_TYPE_INSERT", "add"],
  ["UNIFIED_DIFF_LINE_TYPE_DELETE", "remove"],
  ["UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER", "hunk"],
]);

interface StepWindow {
  /** Position of the first step in the whole transcript. */
  offset?: number;
  /** The steps right before the window. They explain it but become no items. */
  before?: unknown[];
  /**
   * Shows the work itself: what a step did instead of what it once asked, and a
   * line for tools that have no card. The chat view shows neither.
   */
  asWork?: boolean;
}

/**
 * Returns exactly one item per step, in order, because clients merge windows
 * by position. A step with nothing to show becomes a hidden item.
 */
export function stepsToItems(
  steps: unknown[],
  { offset = 0, before = [], asWork = false }: StepWindow = {},
): TranscriptItem[] {
  /** Subagents a planner response announced and no step has shown yet. */
  let announced: NativeToolCall[] = [];
  const start = offset - before.length;

  const items = [...before, ...steps].map((value, index): TranscriptItem => {
    const step = value as NativeStep;
    try {
      if (isPlannerResponse(step)) {
        // Calls that an earlier response left open never belong to a later one.
        announced = (step.plannerResponse?.toolCalls ?? []).filter(
          ({ name }) => name === INVOKE_TOOL,
        );
      }
      const item = stepToItem(
        step,
        start + index,
        () => announced.shift(),
        asWork,
      );
      if (!item) return { kind: "hidden" };
      return {
        ...item,
        status: STATUSES.get(step.status),
        createdAt: step.metadata?.createdAt,
      };
    } catch {
      // A step in an unknown shape must not take the others with it.
      return { kind: "hidden" };
    }
  });
  return items.slice(before.length);
}

function stepToItem(
  step: NativeStep,
  position: number,
  nextAnnounced: () => NativeToolCall | undefined,
  asWork: boolean,
): TranscriptItem | undefined {
  const request = approvalFromStep(step, position);
  if (request && (step.status === WAITING || !asWork)) {
    return { kind: "approval", request };
  }

  const startsSubagent =
    isSubagentMarker(step) || step.metadata?.toolCall?.name === INVOKE_TOOL;
  const subagent = subagentItem(
    step,
    startsSubagent ? nextAnnounced() : undefined,
  );
  if (subagent) return subagent;

  switch (step.type) {
    case "CORTEX_STEP_TYPE_USER_INPUT":
      return userMessage(step);
    case "CORTEX_STEP_TYPE_PLANNER_RESPONSE":
      return agentMessage(step);
    case "CORTEX_STEP_TYPE_RUN_COMMAND":
      return command(step, position);
    case "CORTEX_STEP_TYPE_COMMAND_STATUS":
      return commandOutput(step);
    case "CORTEX_STEP_TYPE_CODE_ACTION":
      return fileChange(step);
    default:
      return tool(step) ?? (asWork ? otherTool(step) : undefined);
  }
}

function userMessage({
  userInput,
  clientMessageId,
}: NativeStep): TranscriptItem | undefined {
  const text = joinTexts(userInput?.items);
  const media = userInput?.media ?? [];
  if (!text && media.length === 0) return undefined;

  const attachments = media.flatMap(
    ({ mimeType, inlineData, payload }): Attachment[] => {
      const data =
        inlineData ??
        (payload?.case === "inlineData" ? payload.value : undefined);
      return data ? [{ mimeType: mimeType ?? "image/png", data }] : [];
    },
  );
  return {
    kind: "user_message",
    text,
    attachments: attachments.length > 0 ? attachments : undefined,
    clientMessageId,
  };
}

function agentMessage({
  plannerResponse = {},
}: NativeStep): TranscriptItem | undefined {
  const { items, modifiedResponse, thinking, thinkingDuration } =
    plannerResponse;
  const response = modifiedResponse?.trim() ? modifiedResponse : "";
  const text = response || joinTexts(items);
  const plan = thinking?.trim() ? thinking : response ? undefined : text;
  if (!text && !plan) return undefined;
  return {
    kind: "agent_message",
    text,
    reasoning: thinking,
    reasoningDuration: thinkingDuration,
    plan,
  };
}

function command(
  step: NativeStep,
  position: number,
): TranscriptItem | undefined {
  const { runCommand = {} } = step;
  const executed = runCommand.commandLine || runCommand.command;
  const proposed = runCommand.proposedCommandLine;
  const waiting = step.status === WAITING;
  const commandLine = waiting ? proposed || executed : executed || proposed;
  if (!commandLine) return undefined;
  return {
    kind: "command",
    command: commandLine,
    cwd: runCommand.cwd,
    output: runCommand.combinedOutput?.full ?? runCommand.output,
    exitCode: runCommand.exitCode,
    commandId: runCommand.commandId,
    approval: waiting
      ? commandApproval(step, position, commandLine)
      : undefined,
  };
}

function commandOutput({
  commandStatus = {},
}: NativeStep): TranscriptItem | undefined {
  const { commandId, status, combined } = commandStatus;
  if (!commandId || !combined || STATUSES.get(status) !== "done")
    return undefined;
  return { kind: "command_output", commandId, output: combined };
}

function fileChange({
  codeAction,
  metadata,
}: NativeStep): TranscriptItem | undefined {
  if (!codeAction) return undefined;
  const edit = codeAction.actionResult?.edit;
  return {
    kind: "file_change",
    description: codeAction.description ?? "Code change",
    operation: FILE_OPERATIONS.get(metadata?.toolCall?.name),
    path: edit?.absoluteUri,
    diff: edit?.diff?.unifiedDiff?.lines?.map(({ type, text = "" }) => ({
      type: DIFF_LINE_TYPES.get(type) ?? "context",
      text,
    })),
  };
}

function line(category: ToolCategory, summary: string): TranscriptItem {
  return { kind: "tool", category, summary };
}

/** Steps that need one line and no card. */
function tool(step: NativeStep): TranscriptItem | undefined {
  switch (step.type) {
    case "CORTEX_STEP_TYPE_SEND_COMMAND_INPUT":
      return step.sendCommandInput?.terminate
        ? line("other", "⏹ Sending termination to command")
        : undefined;
    case "CORTEX_STEP_TYPE_GREP_SEARCH": {
      if (!step.grepSearch) return undefined;
      const { query = "", results, searchPathUri } = step.grepSearch;
      return line(
        "search",
        `Searched \`${query}\` in **${baseName(searchPathUri)}** — ${countResults(results)}`,
      );
    }
    case "CORTEX_STEP_TYPE_FIND": {
      if (!step.find) return undefined;
      const { pattern = "*", results } = step.find;
      return line("search", `Find \`${pattern}\` — ${countResults(results)}`);
    }
    case "CORTEX_STEP_TYPE_VIEW_FILE": {
      if (!step.viewFile) return undefined;
      const { absolutePathUri, startLine, endLine } = step.viewFile;
      const range = startLine && endLine ? ` #L${startLine}-${endLine}` : "";
      return line("read", `Viewed **${baseName(absolutePathUri)}**${range}`);
    }
    case "CORTEX_STEP_TYPE_VIEW_FILE_OUTLINE":
      return step.viewFileOutline
        ? line(
            "outline",
            `Outlined **${baseName(step.viewFileOutline.absolutePathUri)}**`,
          )
        : undefined;
    case "CORTEX_STEP_TYPE_VIEW_CODE_ITEM": {
      if (!step.viewCodeItem) return undefined;
      const { absoluteUri, nodePaths = [] } = step.viewCodeItem;
      const nodes = nodePaths.length > 0 ? ` → ${nodePaths.join(", ")}` : "";
      return line("inspect", `Analyzed **${baseName(absoluteUri)}**${nodes}`);
    }
    case "CORTEX_STEP_TYPE_LIST_DIRECTORY": {
      if (!step.listDirectory) return undefined;
      const { directoryPathUri, results = [] } = step.listDirectory;
      return line(
        "list",
        `Listed **${baseName(directoryPathUri)}/** — ${results.length} items`,
      );
    }
    default:
      return undefined;
  }
}

/** Tools that Porta does not know, such as those of an MCP server. */
function otherTool(step: NativeStep): TranscriptItem | undefined {
  const name = step.metadata?.toolCall?.name;
  return name ? line("other", toolSummary(step) || name) : undefined;
}

function joinTexts(parts: { text?: string }[] = []): string {
  return parts
    .map(({ text }) => text?.trim())
    .filter(Boolean)
    .join("\n\n");
}

function baseName(uri = ""): string {
  return uri.slice(uri.lastIndexOf("/") + 1);
}

function countResults(results: unknown[] = []): string {
  return `${results.length} result${results.length === 1 ? "" : "s"}`;
}
