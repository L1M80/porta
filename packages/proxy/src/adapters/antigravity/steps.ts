/**
 * The parts of Antigravity's native steps that Porta reads.
 *
 * The Language Server sends steps as JSON and leaves out empty fields, so
 * every field is optional.
 */

export const WAITING = "CORTEX_STEP_STATUS_WAITING";
export const DONE = "CORTEX_STEP_STATUS_DONE";
export const CANCELED = "CORTEX_STEP_STATUS_CANCELED";
export const FAILED = "CORTEX_STEP_STATUS_ERROR";

export interface NativeToolCall {
  name?: string;
  argumentsJson?: string;
}

interface NativeFilePermission {
  absolutePathUri?: string;
  isDirectory?: boolean;
  action?: string;
  blockReason?: string;
}

interface NativePermission {
  resource?: { action?: string; target?: string };
  triggerSource?: { detail?: string };
}

export interface NativeQuestionOption {
  id?: string;
  text?: string;
}

export interface NativeQuestion {
  question?: string;
  options?: NativeQuestionOption[];
  isMultiSelect?: boolean;
  /** Set once the question was answered. */
  selectedOptionIds?: string[];
  writeInResponse?: string;
}

interface NativeText {
  text?: string;
}

interface NativeMedia {
  mimeType?: string;
  inlineData?: string;
  payload?: { case?: string; value?: string };
}

interface NativeDiffLine {
  type?: string;
  text?: string;
}

interface NativeError {
  userErrorMessage?: string;
  shortError?: string;
}

export interface NativeStep {
  type?: string;
  status?: string;
  /** Added by Porta to the messages it sent. */
  clientMessageId?: string;
  /** Added by Porta where the Language Server cannot send the step, or its end. */
  _corrupted?: boolean;
  metadata?: {
    createdAt?: string;
    toolCall?: NativeToolCall;
    toolSummary?: string;
    toolAction?: string;
    sourceTrajectoryStepInfo?: { trajectoryId?: string; stepIndex?: number };
  };

  userInput?: { items?: NativeText[]; media?: NativeMedia[] };
  plannerResponse?: {
    items?: NativeText[];
    modifiedResponse?: string;
    thinking?: string;
    thinkingDuration?: string;
    toolCalls?: NativeToolCall[];
  };
  runCommand?: {
    command?: string;
    commandLine?: string;
    proposedCommandLine?: string;
    commandId?: string;
    cwd?: string;
    exitCode?: number;
    output?: string;
    combinedOutput?: { full?: string };
  };
  commandStatus?: { commandId?: string; status?: string; combined?: string };
  sendCommandInput?: { terminate?: boolean };
  codeAction?: {
    description?: string;
    actionResult?: {
      edit?: {
        absoluteUri?: string;
        diff?: { unifiedDiff?: { lines?: NativeDiffLine[] } };
      };
    };
    filePermissionRequest?: NativeFilePermission;
  };
  grepSearch?: {
    query?: string;
    results?: unknown[];
    searchPathUri?: string;
    filePermissionRequest?: NativeFilePermission;
  };
  viewFile?: {
    absolutePathUri?: string;
    startLine?: number;
    endLine?: number;
    filePermissionRequest?: NativeFilePermission;
  };
  viewFileOutline?: {
    absolutePathUri?: string;
    filePermissionRequest?: NativeFilePermission;
  };
  viewCodeItem?: {
    absoluteUri?: string;
    nodePaths?: string[];
    filePermissionRequest?: NativeFilePermission;
  };
  listDirectory?: {
    directoryPathUri?: string;
    results?: unknown[];
    filePermissionRequest?: NativeFilePermission;
  };
  find?: { pattern?: string; results?: unknown[] };
  generic?: { args?: Record<string, unknown> };
  errorMessage?: { error?: NativeError };
  error?: NativeError;
  invokeSubagent?: {
    subagents?: {
      role?: string;
      typeName?: string;
      model?: string;
      modelTier?: string;
      initialPrompt?: string;
    }[];
    /** Older form, for a single subagent. */
    subagentName?: string;
    prompt?: string;
  };

  // Any step can ask the human for something.
  filePermissionRequest?: NativeFilePermission;
  askQuestion?: { questions?: NativeQuestion[] };
  requestedInteraction?: {
    permission?: NativePermission;
    askQuestion?: { questions?: NativeQuestion[] };
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isPlannerResponse(step: unknown): boolean {
  return isRecord(step) && step.type === "CORTEX_STEP_TYPE_PLANNER_RESPONSE";
}

/** Placeholders look like messages of the user, but nobody sent them. */
export function isUserMessage({ type, _corrupted }: NativeStep): boolean {
  return type === "CORTEX_STEP_TYPE_USER_INPUT" && !_corrupted;
}

/**
 * One step that cannot be sent hides all steps before it. What was seen of them
 * earlier still counts.
 */
export function keepSeen(read: NativeStep[], seen: NativeStep[]): NativeStep[] {
  return read.map((step, index) =>
    step._corrupted && seen[index] ? asLastSeen(seen[index]) : step,
  );
}

/** Nobody can tell any more how a step went on that was not done yet. */
export function asLastSeen(step: NativeStep): NativeStep {
  const isOver = [DONE, FAILED, CANCELED].includes(step.status ?? "");
  return isOver ? step : { ...step, status: DONE, _corrupted: true };
}

/** What the agent says about its own tool call. */
export function toolSummary({
  metadata,
  generic,
}: NativeStep): string | undefined {
  const inArguments = generic?.args?.toolSummary;
  return (
    metadata?.toolSummary ??
    (typeof inArguments === "string" ? inArguments : undefined)
  );
}

/** Marks the start of subagents. Older conversations keep no details in it. */
export function isSubagentMarker(step: unknown): boolean {
  return (
    isRecord(step) &&
    (step.type === "CORTEX_STEP_TYPE_INVOKE_SUBAGENT" ||
      step.type === "CORTEX_STEP_TYPE_SUBAGENT")
  );
}
