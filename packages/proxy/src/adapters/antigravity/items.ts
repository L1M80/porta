/** Turns Antigravity's native steps into Porta's transcript items. */

import type {
  Attachment,
  DiffLine,
  FileOperation,
  ItemStatus,
  TranscriptItem,
} from "../../contract/index.js";
import {
  amountOf,
  code,
  fileWord,
  line,
  nameOf,
  toolLine,
} from "../step-words.js";
import { approvalFromStep, commandApproval } from "./approvals.js";
import {
  DONE,
  FAILED,
  WAITING,
  isOver,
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
  ["edit_file", "edit"],
  // These are from older versions.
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
  /** Only what a step did. A thread keeps the requests itself. */
  asWork?: boolean;
}

/** Stands in for a reason that Antigravity does not give. */
export const UNKNOWN_PROBLEM =
  "Antigravity reported an error. Open the conversation there to see it.";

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
      if (!item || item.kind === "hidden") return { kind: "hidden" };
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
  const asked: TranscriptItem | undefined = request && {
    kind: "approval",
    request,
  };
  if (asked && step.status === WAITING) return asked;
  const work = workOf(step, position, nextAnnounced);
  if (work) return work;
  if (asked && !asWork) return asked;
  // The answer to a question is all there was to do.
  return request?.kind === "question" ? undefined : otherTool(step);
}

/** What a step did. That says more than what it asked before. */
function workOf(
  step: NativeStep,
  position: number,
  nextAnnounced: () => NativeToolCall | undefined,
): TranscriptItem | undefined {
  if (step._corruptedReason) return line("other", step._corruptedReason);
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
      return agentMessage(step) ?? failure(step);
    case "CORTEX_STEP_TYPE_RUN_COMMAND":
      return command(step, position);
    case "CORTEX_STEP_TYPE_COMMAND_STATUS":
      return commandOutput(step) ?? { kind: "hidden" };
    case "CORTEX_STEP_TYPE_CODE_ACTION":
      return fileChange(step);
    default:
      return failure(step) ?? tool(step);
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

function agentMessage(step: NativeStep): TranscriptItem | undefined {
  const { items, modifiedResponse, thinking, thinkingDuration } =
    step.plannerResponse ?? {};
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
    error: problemOf(step),
  };
}

function failure(step: NativeStep): TranscriptItem | undefined {
  const message = problemOf(step);
  return message ? { kind: "error", message } : undefined;
}

/**
 * What went wrong, when this step is an error of the agent itself. A tool that
 * fails is none, because the agent goes on after it.
 */
export function problemOf(step: NativeStep): string | undefined {
  const isError =
    step.type === "CORTEX_STEP_TYPE_ERROR_MESSAGE" ||
    (isPlannerResponse(step) && step.status === FAILED);
  if (!isError) return undefined;
  const { userErrorMessage, shortError } =
    step.errorMessage?.error ?? step.error ?? {};
  return userErrorMessage || shortError || UNKNOWN_PROBLEM;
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

function fileChange(step: NativeStep): TranscriptItem | undefined {
  const { codeAction } = step;
  if (!codeAction) return undefined;
  const { actionSpec, actionResult: { edit } = {} } = codeAction;
  const operation = operationOf(step);
  // A change that was refused or that failed has no result.
  const asked = step.filePermissionRequest ?? codeAction.filePermissionRequest;
  const wanted = actionSpec?.command?.file ?? actionSpec?.createFile?.path;
  return {
    kind: "file_change",
    description: codeAction.description ?? fileWord(operation),
    operation,
    path: edit?.absoluteUri ?? asked?.absolutePathUri ?? wanted?.absoluteUri,
    diff: edit?.diff?.unifiedDiff?.lines?.map(({ type, text = "" }) => ({
      type: DIFF_LINE_TYPES.get(type) ?? "context",
      text,
    })),
  };
}

function operationOf({
  codeAction,
  metadata,
}: NativeStep): FileOperation | undefined {
  const { createFile } = codeAction?.actionSpec ?? {};
  if (!createFile) return FILE_OPERATIONS.get(metadata?.toolCall?.name);
  // An agent can also let a tool overwrite a file that does not exist yet.
  const isNew =
    !createFile.overwrite || codeAction?.actionResult?.edit?.createFile;
  return isNew ? "create" : "edit";
}

/** Steps that need one line and no card. */
function tool(step: NativeStep): TranscriptItem | undefined {
  // Until a step is done, nobody knows how much it finds.
  const amount = (results: unknown[] = []): number | undefined =>
    step.status === DONE ? results.length : undefined;

  switch (step.type) {
    case "CORTEX_STEP_TYPE_SEND_COMMAND_INPUT":
      return (
        step.sendCommandInput &&
        line(
          "other",
          step.sendCommandInput.terminate
            ? "Stopped a running command"
            : "Sent input to a running command",
        )
      );
    case "CORTEX_STEP_TYPE_GREP_SEARCH": {
      if (!step.grepSearch) return undefined;
      const { query = "", results, searchPathUri: place } = step.grepSearch;
      return toolLine.search(query, { place, found: amount(results) });
    }
    case "CORTEX_STEP_TYPE_FIND": {
      if (!step.find) return undefined;
      const { pattern = "*", results } = step.find;
      return toolLine.findFiles(pattern, { found: amount(results) });
    }
    case "CORTEX_STEP_TYPE_SEARCH_WEB":
      return step.searchWeb && toolLine.searchWeb(step.searchWeb.query);
    case "CORTEX_STEP_TYPE_VIEW_FILE":
      return step.viewFile && readFile(step.viewFile);
    case "CORTEX_STEP_TYPE_VIEW_FILE_OUTLINE":
      return (
        step.viewFileOutline &&
        line(
          "outline",
          `Read the outline of ${nameOf(step.viewFileOutline.absolutePathUri ?? "")}`,
        )
      );
    case "CORTEX_STEP_TYPE_VIEW_CODE_ITEM": {
      if (!step.viewCodeItem) return undefined;
      const { absoluteUri = "", nodePaths = [] } = step.viewCodeItem;
      const file = nameOf(absoluteUri);
      const nodes = nodePaths.map(code).join(", ");
      return line(
        "inspect",
        nodes ? `Read ${nodes} in ${file}` : `Read ${file}`,
      );
    }
    case "CORTEX_STEP_TYPE_LIST_DIRECTORY": {
      if (!step.listDirectory) return undefined;
      const { directoryPathUri = "", results } = step.listDirectory;
      const found = amount(results);
      const items = found === undefined ? "" : ` — ${amountOf(found, "item")}`;
      return line("list", `Listed ${nameOf(directoryPathUri)}${items}`);
    }
    default:
      return undefined;
  }
}

function readFile({
  absolutePathUri = "",
  startLine = 0,
  endLine,
  numLines = 0,
}: NonNullable<NativeStep["viewFile"]>): TranscriptItem {
  const last = endLine === undefined ? undefined : endLine + 1;
  const isWhole = startLine === 0 && (!last || last >= numLines);
  return isWhole
    ? toolLine.read(absolutePathUri)
    : toolLine.read(absolutePathUri, startLine + 1, last);
}

/** A tool without words of its own, such as one of an MCP server. */
function otherTool(step: NativeStep): TranscriptItem | undefined {
  const name = step.metadata?.toolCall?.name;
  if (!name) return undefined;
  // Only its end tells whether it is a note that Antigravity does not show.
  if (step.generic && !isOver(step)) return undefined;
  const {
    hidden,
    titlePrefix,
    titleParts = [],
  } = step.generic?.result?.stepRenderInfo ?? {};
  if (hidden) return undefined;
  const { Url: address } = step.generic?.args ?? {};
  if (name === "read_url_content" && typeof address === "string")
    return toolLine.open(address);
  const subject = joinTexts(titleParts);
  if (titlePrefix)
    return line(
      "other",
      `${titlePrefix} ${subject ? code(subject) : ""}`.trim(),
    );
  const summary = toolSummary(step);
  return summary ? line("other", summary) : toolLine.use(name);
}

function joinTexts(parts: { text?: string }[] = []): string {
  return parts
    .map(({ text }) => text?.trim())
    .filter(Boolean)
    .join("\n\n");
}
