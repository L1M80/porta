/** What Codex asks the human, and how each answer goes back. */

import { existsSync } from "node:fs";
import type {
  ApprovalAnswer,
  ApprovalOption,
  ApprovalQuestion,
  ApprovalRequest,
  ApprovalResponse,
} from "../../contract/index.js";
import { AdapterError } from "../types.js";
import { fileItem } from "./items.js";
import type {
  Elicitation,
  FileChange,
  FormField,
  RequestedPermissions,
  ServerRequest,
} from "./protocol.js";
import { diffText, limitText, MAX_CHARS } from "../text.js";
import { withoutShell } from "./text.js";

export interface PendingApproval {
  request: Omit<ApprovalRequest, "id">;
  /** The request leaves something out. The steps of the item show more. */
  isCut?: boolean;
  /** What Codex gets for this answer. Throws when the answer does not fit. */
  resultFor(response: ApprovalResponse): unknown;
}

type ParamsOf<M extends ServerRequest["method"]> = Extract<
  ServerRequest,
  { method: M }
>["params"];

const DENY: ApprovalOption = { id: "deny", intent: "deny", label: "Deny" };
const ALLOW: ApprovalOption = { id: "allow", intent: "allow", label: "Allow" };
const ALLOW_LONGER: ApprovalOption = {
  id: "allow_session",
  intent: "allow",
  label: "Allow for this turn",
};
const SKIP: ApprovalOption = { id: "skip", intent: "deny", label: "Skip" };

/** Undefined when Porta cannot show the request. It then counts as denied. */
export function toApproval(
  request: ServerRequest,
  changes: FileChange[],
  /** On the server that the user's own Codex clients use. */
  shared: boolean,
): PendingApproval | undefined {
  const pending = readRequest(request, changes);
  // Codex forgets what it was allowed when the session closes. Porta closes it
  // with the answer, but another client can keep it open there.
  return pending && shared ? forWholeSession(pending) : pending;
}

export type PassOnAnswer = "no" | "once" | "session";

/**
 * Porta's own question, before another client gets a prompt that is not from
 * the human. Codex can be allowed more there than in this thread.
 */
export function toPassOn(): PendingApproval {
  const answers: Record<keyof Decisions, PassOnAnswer> = {
    deny: "no",
    allow: "once",
    allowSession: "session",
  };
  return forWholeSession(
    decision(
      {
        kind: "tool",
        title: "Let Codex answer in its other window?",
        detail:
          "This session is open in another Codex window, so Codex would answer there. The settings of that window decide what it may do without asking you, and this time the question is not from you.",
      },
      answers,
    ),
  );
}

function forWholeSession(pending: PendingApproval): PendingApproval {
  const options = pending.request.options.map((option) =>
    option.id === ALLOW_LONGER.id
      ? { ...option, label: "Allow for this session" }
      : option,
  );
  return { ...pending, request: { ...pending.request, options } };
}

function readRequest(
  request: ServerRequest,
  changes: FileChange[],
): PendingApproval | undefined {
  switch (request.method) {
    case "item/commandExecution/requestApproval":
      return command(request.params);
    case "item/fileChange/requestApproval":
      return fileChange(request.params, changes);
    case "item/permissions/requestApproval":
      return permissions(request.params);
    case "item/tool/requestUserInput":
      return userInput(request.params);
    case "mcpServer/elicitation/request":
      return elicitation(request.params);
    default:
      return undefined;
  }
}

// ── Allow or deny ──

interface Decisions {
  allow: unknown;
  /** Undefined when Codex does not offer it. */
  allowSession: unknown;
  deny: unknown;
}

function decision(
  request: Omit<ApprovalRequest, "id" | "options">,
  { allow, allowSession, deny }: Decisions,
): PendingApproval {
  const choices = [
    { option: DENY, result: deny },
    { option: ALLOW_LONGER, result: allowSession },
    { option: ALLOW, result: allow },
  ].filter(({ result }) => result !== undefined);
  return {
    request: { ...request, options: choices.map(({ option }) => option) },
    resultFor: (response) => {
      const chosen = choices.find(
        ({ option }) =>
          "optionId" in response && option.id === response.optionId,
      );
      if (!chosen) throw unfit("Choose one of the offered options.");
      return chosen.result;
    },
  };
}

function command(
  params: ParamsOf<"item/commandExecution/requestApproval">,
): PendingApproval {
  const { kind, cwd, reason, networkApprovalContext: network } = params;
  const access =
    params.additionalPermissions &&
    describePermissions(params.additionalPermissions);
  return decision(
    {
      kind: "command",
      title: network
        ? `Let this command connect to ${network.host}?`
        : kind === "writeStdin"
          ? "Send this input to a running command?"
          : "Run this command?",
      subject: params.command ? withoutShell(params.command) : undefined,
      detail: lines(reason, access && `This also lets it ${access}.`),
      cwd: cwd ?? undefined,
    },
    {
      allow: { decision: "accept" },
      allowSession: params.availableDecisions?.includes("acceptForSession")
        ? { decision: "acceptForSession" }
        : undefined,
      // Codex also has "cancel", but that ends the whole turn.
      deny: { decision: "decline" },
    },
  );
}

function fileChange(
  { reason, grantRoot }: ParamsOf<"item/fileChange/requestApproval">,
  changes: FileChange[],
): PendingApproval {
  const isOne = changes.length === 1;
  const diffs = changes.map((change) => {
    const diff = diffText(fileItem(change).diff ?? []);
    return isOne ? diff : `${describeChange(change)}\n${diff}`;
  });
  const detail = diffs.join("\n\n");
  const pending = decision(
    {
      kind: "file_change",
      title: isOne ? "Change this file?" : "Change these files?",
      subject: changes.map(describeChange).join(", ") || undefined,
      detail: lines(
        reason,
        grantRoot &&
          `This also allows changes in ${grantRoot} for the rest of the session.`,
        limitText(detail),
      ),
    },
    {
      allow: { decision: "accept" },
      allowSession: { decision: "acceptForSession" },
      deny: { decision: "decline" },
    },
  );
  return { ...pending, isCut: detail.length > MAX_CHARS };
}

function describeChange({ path, kind }: FileChange): string {
  const { type, move_path: target } = kind;
  if (type === "delete") return `${path} (delete)`;
  if (type === "update" && !target) return path;
  const name = target ? `${path} → ${target}` : path;
  // Codex also adds or moves a file to the place of one that is there.
  if (existsSync(target ?? path)) return `${name} (replace)`;
  return type === "add" ? `${name} (new)` : name;
}

function permissions(
  params: ParamsOf<"item/permissions/requestApproval">,
): PendingApproval {
  const requested = params.permissions;
  return decision(
    {
      // Kind "file_access" shows a single path, and everything must be seen.
      kind: "tool",
      title: "Allow this access outside the sandbox?",
      subject: describePermissions(requested),
      detail: params.reason ?? undefined,
      cwd: params.cwd,
    },
    {
      allow: { permissions: requested, scope: "turn" },
      allowSession: { permissions: requested, scope: "session" },
      deny: { permissions: {}, scope: "turn" },
    },
  );
}

function describePermissions({
  network,
  fileSystem,
}: RequestedPermissions): string {
  const { read, write, entries } = fileSystem ?? {};
  const paths = entries?.map(
    ({ access, path }) =>
      `${access} ${path.path ?? path.pattern ?? JSON.stringify(path.value)}`,
  ) ?? [
    ...(read ?? []).map((path) => `read ${path}`),
    ...(write ?? []).map((path) => `write ${path}`),
  ];
  return [...(network?.enabled ? ["use the network"] : []), ...paths].join(
    ", ",
  );
}

function lines(...parts: (string | null | undefined)[]): string | undefined {
  return parts.filter(Boolean).join("\n") || undefined;
}

// ── Questions ──

function question(
  request: Pick<ApprovalRequest, "title" | "detail">,
  questions: ApprovalQuestion[],
  {
    answered,
    skipped,
  }: {
    answered: (answers: ApprovalAnswer[]) => unknown;
    skipped: unknown;
  },
): PendingApproval {
  return {
    request: { ...request, kind: "question", options: [SKIP], questions },
    resultFor: (response) => {
      if ("optionId" in response) {
        if (response.optionId === SKIP.id) return skipped;
        throw unfit("Choose one of the offered options.");
      }
      const { answers } = response;
      if (!questions.every((entry) => isAnswered(entry, answers))) {
        throw unfit("Answer every question, or skip them.");
      }
      return answered(answers);
    },
  };
}

function isAnswered(
  { id, options, multiSelect, allowsText }: ApprovalQuestion,
  answers: ApprovalAnswer[],
): boolean {
  const answer = answers.find(({ questionId }) => questionId === id);
  if (!answer) return false;
  const { optionIds, text } = answer;
  return (
    optionIds.every((chosen) =>
      options.some((option) => option.id === chosen),
    ) &&
    optionIds.length <= (multiSelect ? options.length : 1) &&
    (optionIds.length > 0 || (allowsText && !!text?.trim()))
  );
}

function userInput({
  questions,
}: ParamsOf<"item/tool/requestUserInput">): PendingApproval {
  const skipped = { answers: {} };
  if (questions.some(({ isSecret }) => isSecret)) {
    return {
      request: {
        kind: "tool",
        title: "Codex asks for a secret",
        subject: questions.map((entry) => entry.question).join("\n"),
        detail:
          "Porta would keep your answer in the thread. Skip this, and set the secret up on that machine instead.",
        options: [SKIP],
      },
      resultFor: () => skipped,
    };
  }
  return question(
    { title: "Input requested" },
    questions.map((entry) => ({
      id: entry.id,
      text: entry.question,
      options: (entry.options ?? []).map(({ label, description }) => ({
        id: label,
        label,
        description,
      })),
      multiSelect: false,
      allowsText: entry.isOther || !entry.options?.length,
    })),
    {
      answered: (answers) => ({
        answers: Object.fromEntries(
          answers.map(({ questionId, optionIds, text }) => [
            questionId,
            // Codex marks text of the person's own like this in its terminal.
            {
              answers: [...optionIds, ...(text ? [`user_note: ${text}`] : [])],
            },
          ]),
        ),
      }),
      skipped,
    },
  );
}

// ── Requests of MCP servers ──

const DECLINE = { action: "decline", content: null, _meta: null };

function accept(
  content: Record<string, unknown>,
  _meta: unknown = null,
): unknown {
  return { action: "accept", content, _meta };
}

function elicitation(params: Elicitation): PendingApproval | undefined {
  const { mode, message, url, _meta: meta } = params;
  if (mode === "url") {
    return decision(
      { kind: "tool", title: message, subject: url },
      { allow: accept({}), allowSession: undefined, deny: DECLINE },
    );
  }
  if (mode !== "form") return undefined;

  const { properties = {}, required = [] } = params.requestedSchema ?? {};
  if (Object.keys(properties).length > 0) {
    return form(message, properties, required);
  }
  return decision(
    {
      kind: "tool",
      title: message,
      subject: meta?.tool_name,
      detail: meta?.tool_params
        ? limitText(JSON.stringify(meta.tool_params, null, 2))
        : undefined,
    },
    {
      allow: accept({}),
      allowSession: meta?.persist?.includes("session")
        ? accept({}, { persist: "session" })
        : undefined,
      deny: DECLINE,
    },
  );
}

const LEAVE_EMPTY = { id: "empty", label: "Leave empty" };

function form(
  title: string,
  properties: Record<string, FormField>,
  required: string[],
): PendingApproval {
  const fields = Object.entries(properties).map(([name, field]) => {
    const choices = choicesOf(field);
    const options = choices.map(({ label }, index) => ({
      id: String(index),
      label,
    }));
    const question: ApprovalQuestion = {
      id: name,
      text: [field.title ?? name, field.description].filter(Boolean).join("\n"),
      options: required.includes(name) ? options : [...options, LEAVE_EMPTY],
      multiSelect: field.type === "array",
      allowsText: choices.length === 0,
    };
    return { name, field, choices, question };
  });

  return question(
    { title },
    fields.map((entry) => entry.question),
    {
      answered: (answers) => {
        const content: Record<string, unknown> = {};
        for (const { name, field, choices } of fields) {
          const answer = answers.find(({ questionId }) => questionId === name)!;
          if (answer.optionIds.includes(LEAVE_EMPTY.id)) continue;
          const chosen = answer.optionIds.map(
            (id) => choices[Number(id)].value,
          );
          content[name] =
            field.type === "array"
              ? chosen
              : (chosen[0] ?? typedText(field, answer.text ?? ""));
        }
        return accept(content);
      },
      skipped: DECLINE,
    },
  );
}

function choicesOf(field: FormField): { value: unknown; label: string }[] {
  if (field.type === "boolean") {
    return [
      { value: true, label: "Yes" },
      { value: false, label: "No" },
    ];
  }
  const named = field.oneOf ?? field.items?.anyOf;
  if (named)
    return named.map(({ const: value, title }) => ({ value, label: title }));
  return (field.enum ?? field.items?.enum ?? []).map((value) => ({
    value,
    label: value,
  }));
}

function typedText({ type, title }: FormField, text: string): unknown {
  if (type !== "number" && type !== "integer") return text;
  const number = Number(text);
  if (!text.trim() || Number.isNaN(number)) {
    throw unfit(`Enter a number${title ? ` for "${title}"` : ""}.`);
  }
  return number;
}

function unfit(message: string): AdapterError {
  return new AdapterError("agent_error", message);
}
