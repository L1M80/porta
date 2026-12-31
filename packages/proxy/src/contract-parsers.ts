/** Checks untrusted data against the contract. */

import type {
  AccessLevel,
  ActivityItem,
  AgentMessageItem,
  ApprovalAnswer,
  ApprovalKind,
  ApprovalOption,
  ApprovalQuestion,
  ApprovalQuestionOption,
  ApprovalRequest,
  ApprovalResponse,
  Attachment,
  DiffLine,
  FileOperation,
  ItemStatus,
  RunError,
  RunErrorCode,
  SubagentAction,
  SubagentEntry,
  TokenUsage,
  ToolCategory,
} from "./contract/index.js";
import {
  count,
  flag,
  list,
  matching,
  number,
  object,
  oneOf,
  optional,
  reject,
  text,
  timestamp,
  variant,
  type Parser,
} from "./parse.js";

export const attachment = object<Attachment>({ mimeType: text, data: text });

/** Provider-defined tokens, never a CLI option or free-form instructions. */
export const effortLevel = matching(
  /^[a-z][a-z0-9_-]{0,31}$/,
  "an effort level",
);

export const accessLevel = oneOf<AccessLevel>({
  ask: true,
  edit: true,
  plan: true,
  auto: true,
  full: true,
});

const itemStatus = oneOf<ItemStatus>({
  queued: true,
  pending: true,
  generating: true,
  running: true,
  waiting: true,
  done: true,
  failed: true,
  canceled: true,
  interrupted: true,
  invalid: true,
});

export const runError: Parser<RunError> = object({
  code: oneOf<RunErrorCode>({
    session_busy: true,
    session_not_found: true,
    agent_unavailable: true,
    environment_offline: true,
    connection_lost: true,
    server_stopped: true,
    unfinished: true,
    stop_unconfirmed: true,
    quota_exhausted: true,
    agent_error: true,
  }),
  resetAt: optional(timestamp),
  message: text,
});

export const usage: Parser<TokenUsage> = object({
  inputTokens: count,
  outputTokens: count,
  totalTokens: count,
  estimated: optional(flag),
});

const questionOption: Parser<ApprovalQuestionOption> = object({
  id: text,
  label: text,
  description: optional(text),
  allowsText: optional(flag),
});

const question: Parser<ApprovalQuestion> = object({
  id: text,
  text,
  options: list(questionOption),
  multiSelect: flag,
  allowsText: flag,
  answer: optional(object({ optionIds: list(text), text: optional(text) })),
});

const approvalOption: Parser<ApprovalOption> = object({
  id: text,
  intent: oneOf<ApprovalOption["intent"]>({ allow: true, deny: true }),
  label: text,
});

export const approvalRequest: Parser<ApprovalRequest> = object({
  id: text,
  kind: oneOf<ApprovalKind>({
    command: true,
    file_access: true,
    file_change: true,
    tool: true,
    question: true,
  }),
  title: text,
  subject: optional(text),
  isDirectory: optional(flag),
  detail: optional(text),
  cwd: optional(text),
  options: list(approvalOption),
  questions: optional(list(question)),
});

const approvalAnswer: Parser<ApprovalAnswer> = object({
  questionId: text,
  optionIds: list(text),
  text: optional(text),
});

export const approvalResponse: Parser<ApprovalResponse> = (value, path) => {
  const { optionId, answers } = object<{
    optionId?: string;
    answers?: ApprovalAnswer[];
  }>({
    optionId: optional(text),
    answers: optional(list(approvalAnswer)),
  })(value, path);
  if (optionId !== undefined) return { optionId };
  return answers ? { answers } : reject(path, "an answer");
};

const itemBase: {
  status: Parser<ItemStatus | undefined>;
  createdAt: Parser<string | undefined>;
} = { status: optional(itemStatus), createdAt: optional(timestamp) };

const agentMessage: Parser<Omit<AgentMessageItem, "kind">> = object({
  ...itemBase,
  text,
  reasoning: optional(text),
  reasoningDuration: optional(text),
  plan: optional(text),
  error: optional(text),
});

const diffLine: Parser<DiffLine> = object({
  type: oneOf<DiffLine["type"]>({
    context: true,
    add: true,
    remove: true,
    hunk: true,
  }),
  text,
});

const subagentEntry: Parser<SubagentEntry> = object({
  id: optional(text),
  role: text,
  typeName: text,
  model: optional(text),
  status: optional(itemStatus),
  details: list(
    object<SubagentEntry["details"][number]>({
      label: text,
      text,
      isResult: optional(flag),
    }),
  ),
});

export const activityItem = variant<"kind", ActivityItem>("kind", {
  agent_message: agentMessage,
  command: object({
    ...itemBase,
    command: text,
    cwd: optional(text),
    output: optional(text),
    exitCode: optional(number),
    commandId: optional(text),
    approval: optional(approvalRequest),
  }),
  file_change: object({
    ...itemBase,
    description: text,
    operation: optional(
      oneOf<FileOperation>({
        create: true,
        edit: true,
        delete: true,
        move: true,
      }),
    ),
    path: optional(text),
    diff: optional(list(diffLine)),
  }),
  subagent: object({
    ...itemBase,
    action: oneOf<SubagentAction>({
      invoke: true,
      define: true,
      manage: true,
      message: true,
    }),
    title: text,
    description: optional(text),
    agents: list(subagentEntry),
  }),
  tool: object({
    ...itemBase,
    category: oneOf<ToolCategory>({
      search: true,
      read: true,
      outline: true,
      inspect: true,
      list: true,
      web: true,
      other: true,
    }),
    summary: text,
  }),
});
