/**
 * What Antigravity asks the human, and how it is answered.
 *
 * Porta keeps nothing between a request and its answer, so the ID of an
 * approval holds everything that is needed to build the answer. It also changes
 * with everything that the human gets to see.
 */

import { createHash } from "node:crypto";
import type {
  ApprovalOption,
  ApprovalQuestion,
  ApprovalRequest,
  TranscriptItem,
} from "../../contract/index.js";
import {
  WAITING,
  isRecord,
  toolSummary,
  type NativeQuestion,
  type NativeQuestionOption,
  type NativeStep,
} from "./steps.js";

/** Named after the field that the Language Server reads the answer from. */
type ExpectedAnswer =
  | { answer: "filePermission"; absolutePathUri: string }
  | { answer: "permission" }
  | { answer: "askQuestion"; questions: NativeQuestion[] };

type ApprovalTarget = ExpectedAnswer & {
  trajectoryId: string;
  stepIndex: number;
  /** Where the step is in the conversation. */
  position: number;
};

const FILE_OPTIONS: ApprovalOption[] = [
  { id: "deny", intent: "deny", label: "Deny" },
  { id: "once", intent: "allow", label: "Allow Once" },
  { id: "conversation", intent: "allow", label: "Allow This Conversation" },
];

/** Values of the Language Server's permission scope, by option ID. */
const FILE_SCOPES: Record<string, number> = {
  deny: 0,
  once: 1,
  conversation: 2,
};

const TOOL_OPTIONS: ApprovalOption[] = [
  { id: "deny", intent: "deny", label: "Deny" },
  { id: "allow", intent: "allow", label: "Allow" },
];

const COMMAND_OPTIONS: ApprovalOption[] = [
  { id: "deny", intent: "deny", label: "Reject" },
  { id: "allow", intent: "allow", label: "Approve" },
];

const QUESTION_OPTIONS: ApprovalOption[] = [
  { id: "skip", intent: "deny", label: "Skip" },
];

/** The answer cannot be passed on. The message is for the person who gave it. */
export class InvalidApprovalError extends Error {}

// ── Requests ──

/**
 * What a step asks for instead of showing its own card. Commands are not
 * included, because their request belongs on the card.
 */
export function approvalFromStep(
  step: NativeStep,
  position: number,
): ApprovalRequest | undefined {
  return (
    fileAccessRequest(step, position) ??
    toolAccessRequest(step, position) ??
    questionRequest(step, position)
  );
}

export function commandApproval(
  step: NativeStep,
  position: number,
  command: string,
): ApprovalRequest {
  return approvalRequest(
    step,
    position,
    { answer: "permission" },
    {
      kind: "command",
      title: "Run this command?",
      subject: command,
      cwd: step.runCommand?.cwd,
      options: COMMAND_OPTIONS,
    },
  );
}

function approvalRequest(
  step: NativeStep,
  position: number,
  expected: { answer: ExpectedAnswer["answer"] } & Record<string, unknown>,
  request: Omit<ApprovalRequest, "id">,
): ApprovalRequest {
  const source = step.metadata?.sourceTrajectoryStepInfo;
  const target = {
    trajectoryId: source?.trajectoryId,
    stepIndex: Number(source?.stepIndex ?? position),
    position,
    shown: digestOf(step, request),
    ...expected,
  };
  const answerable = step.status === WAITING && isApprovalTarget(target);
  return {
    ...request,
    id: Buffer.from(JSON.stringify(target)).toString("base64url"),
    options: answerable ? request.options : [],
  };
}

/**
 * One step can ask more than once, and after an undo, another step can be in
 * its place. This tells their requests apart.
 */
function digestOf(
  step: NativeStep,
  { kind, title, subject, cwd, detail }: Omit<ApprovalRequest, "id">,
): string {
  const shown = [
    step.metadata?.createdAt,
    step.requestedInteraction?.permission?.resource,
    kind,
    title,
    subject,
    cwd,
    // The target has the questions. This is how they were answered.
    kind === "question" ? undefined : detail,
  ];
  return createHash("sha256")
    .update(JSON.stringify(shown))
    .digest("hex")
    .slice(0, 16);
}

/** What an item asks the human, if it does. */
export function requestIn(item: TranscriptItem): ApprovalRequest | undefined {
  if (item.kind === "approval") return item.request;
  return item.kind === "command" ? item.approval : undefined;
}

function fileAccessRequest(
  step: NativeStep,
  position: number,
): ApprovalRequest | undefined {
  const scoped =
    step.filePermissionRequest ??
    step.viewFile?.filePermissionRequest ??
    step.listDirectory?.filePermissionRequest ??
    step.codeAction?.filePermissionRequest ??
    step.grepSearch?.filePermissionRequest ??
    step.viewFileOutline?.filePermissionRequest ??
    step.viewCodeItem?.filePermissionRequest;
  if (scoped) {
    const { absolutePathUri, isDirectory, blockReason } = scoped;
    const action =
      scoped.action ?? (step.codeAction ? "write_file" : "read_file");
    return approvalRequest(
      step,
      position,
      { answer: "filePermission", absolutePathUri },
      {
        kind: "file_access",
        title: fileAccessTitle(action),
        subject:
          absolutePathUri && isDirectory
            ? `${absolutePathUri} (directory)`
            : absolutePathUri,
        detail: blockReason
          ?.replace("BLOCK_REASON_", "")
          .replaceAll("_", " ")
          .toLowerCase(),
        options: FILE_OPTIONS,
      },
    );
  }

  const resource = step.requestedInteraction?.permission?.resource;
  if (resource?.action !== "read_file" && resource?.action !== "write_file") {
    return undefined;
  }
  return approvalRequest(
    step,
    position,
    { answer: "permission" },
    {
      kind: "file_access",
      title: fileAccessTitle(resource.action),
      subject: resource.target,
      options: TOOL_OPTIONS,
    },
  );
}

function fileAccessTitle(action: string): string {
  switch (action) {
    case "write_file":
      return "Allow write access to this path:";
    case "read_file":
      return "Allow read access to this path:";
    default:
      return "File access requested:";
  }
}

function toolAccessRequest(
  step: NativeStep,
  position: number,
): ApprovalRequest | undefined {
  const permission = step.requestedInteraction?.permission;
  if (!permission || isCommand(step)) return undefined;

  const { resource } = permission;
  const tool = step.metadata?.toolCall?.name;
  const summary = toolSummary(step);
  const reason = permission.triggerSource?.detail || tool || resource?.action;
  return approvalRequest(
    step,
    position,
    { answer: "permission" },
    {
      kind: "tool",
      title:
        resource?.action === "read_url"
          ? "Allow web access to:"
          : "Allow tool access:",
      subject:
        resource?.target || tool || resource?.action || "Permission requested",
      detail: reason
        ? `${summary || "Permission requested"} (${reason})`
        : summary || undefined,
      options: TOOL_OPTIONS,
    },
  );
}

function isCommand(step: NativeStep): boolean {
  return step.type === "CORTEX_STEP_TYPE_RUN_COMMAND" && !!step.runCommand;
}

function questionRequest(
  step: NativeStep,
  position: number,
): ApprovalRequest | undefined {
  const requested = step.requestedInteraction?.askQuestion;
  const questions = (step.askQuestion ?? requested)?.questions ?? [];
  if (
    questions.length === 0 ||
    (step.type !== "CORTEX_STEP_TYPE_ASK_QUESTION" && !requested)
  ) {
    return undefined;
  }
  const repeated = questions.map(({ question, options, isMultiSelect }) => ({
    question,
    options,
    isMultiSelect,
  }));
  return approvalRequest(
    step,
    position,
    { answer: "askQuestion", questions: repeated },
    {
      kind: "question",
      title: "Input requested",
      detail: givenAnswer(questions),
      options: QUESTION_OPTIONS,
      questions: questions.map(approvalQuestion),
    },
  );
}

function approvalQuestion(
  { question, options = [], isMultiSelect }: NativeQuestion,
  questionIndex: number,
): ApprovalQuestion {
  return {
    id: String(questionIndex),
    text: question ?? "",
    options: options.map((option, index) => {
      const id = optionId(option, questionIndex, index);
      const label = option.text ?? id;
      return { id, label, allowsText: /\b(other|custom|write)\b/i.test(label) };
    }),
    multiSelect: !!isMultiSelect,
    allowsText: options.length === 0,
  };
}

function optionId(
  option: NativeQuestionOption,
  questionIndex: number,
  optionIndex: number,
): string {
  return option.id ?? option.text ?? `${questionIndex}-${optionIndex}`;
}

/** The contract has no field for the answer that was given, so it goes here. */
function givenAnswer(questions: NativeQuestion[]): string | undefined {
  const given = questions.flatMap((question, questionIndex) => [
    ...approvalQuestion(question, questionIndex)
      .options.filter(({ id }) => question.selectedOptionIds?.includes(id))
      .map(({ label }) => label),
    ...(question.writeInResponse ? [question.writeInResponse] : []),
  ]);
  return given.length > 0 ? `Answered: ${given.join(", ")}` : undefined;
}

// ── Answers ──

/**
 * The `interaction` to send with `HandleCascadeUserInteraction`. Both values
 * come from a client, so neither is trusted.
 */
export function buildInteraction(
  approvalId: unknown,
  response: unknown,
): Record<string, unknown> {
  const target = decodeTarget(approvalId);
  const { trajectoryId, stepIndex } = target;
  switch (target.answer) {
    case "filePermission": {
      const { id, intent } = chosenOption(FILE_OPTIONS, response);
      const { absolutePathUri } = target;
      return {
        trajectoryId,
        stepIndex,
        filePermission: {
          allow: intent === "allow",
          scope: FILE_SCOPES[id],
          absolutePathUri,
        },
      };
    }
    case "permission": {
      const { intent } = chosenOption(TOOL_OPTIONS, response);
      return {
        trajectoryId,
        stepIndex,
        permission: { allow: intent === "allow" },
      };
    }
    case "askQuestion": {
      const responses = questionResponses(target.questions, response);
      return {
        trajectoryId,
        stepIndex,
        askQuestion: { responses, cancelled: false },
      };
    }
  }
}

/** Where the step that asks is in the conversation. */
export function requestPosition(approvalId: unknown): number {
  return decodeTarget(approvalId).position;
}

function decodeTarget(approvalId: unknown): ApprovalTarget {
  try {
    const target: unknown = JSON.parse(
      Buffer.from(String(approvalId), "base64url").toString("utf8"),
    );
    if (isApprovalTarget(target)) return target;
  } catch {
    // Not JSON, so not an ID that Porta made.
  }
  throw new InvalidApprovalError(
    "Porta does not know this request. Reload the page and answer it again.",
  );
}

function isApprovalTarget(value: unknown): value is ApprovalTarget {
  if (!isRecord(value)) return false;
  const { trajectoryId, stepIndex, position, answer } = value;
  const { absolutePathUri, questions } = value;
  if (typeof trajectoryId !== "string" || !trajectoryId) return false;
  if (!Number.isInteger(stepIndex) || !Number.isInteger(position)) return false;
  switch (answer) {
    case "filePermission":
      return typeof absolutePathUri === "string";
    case "permission":
      return true;
    case "askQuestion":
      return Array.isArray(questions) && questions.every(isQuestion);
    default:
      return false;
  }
}

function isQuestion(value: unknown): value is NativeQuestion {
  if (!isRecord(value)) return false;
  const { options = [] } = value;
  return Array.isArray(options) && options.every(isRecord);
}

function chosenOption(
  options: ApprovalOption[],
  response: unknown,
): ApprovalOption {
  const chosen = isRecord(response) ? response.optionId : undefined;
  const option = options.find(({ id }) => id === chosen);
  if (!option) throw unfitResponse();
  return option;
}

/** Each entry repeats the native question next to its answer. */
function questionResponses(
  questions: NativeQuestion[],
  response: unknown,
): Record<string, unknown>[] {
  if (!isRecord(response)) throw unfitResponse();
  if (response.optionId === "skip") {
    return questions.map((question) => ({
      ...question,
      selectedOptionIds: [],
      skipped: true,
    }));
  }

  const answers = Array.isArray(response.answers) ? response.answers : [];
  if (answers.length !== questions.length) throw unfitResponse();
  return questions.map((question, questionIndex) => {
    const answer: unknown = answers.find(
      (entry) => isRecord(entry) && entry.questionId === String(questionIndex),
    );
    if (!isRecord(answer) || !Array.isArray(answer.optionIds))
      throw unfitResponse();

    const offered = (question.options ?? []).map((option, index) =>
      optionId(option, questionIndex, index),
    );
    const selected: string[] = answer.optionIds;
    const text = typeof answer.text === "string" ? answer.text.trim() : "";
    if (
      !selected.every((id) => offered.includes(id)) ||
      (selected.length > 1 && !question.isMultiSelect) ||
      (selected.length === 0 && !text)
    ) {
      throw unfitResponse();
    }
    return {
      ...question,
      selectedOptionIds: selected,
      ...(text ? { writeInResponse: text } : {}),
    };
  });
}

function unfitResponse(): InvalidApprovalError {
  return new InvalidApprovalError(
    "This answer does not fit the request. Reload the page and answer it again.",
  );
}
