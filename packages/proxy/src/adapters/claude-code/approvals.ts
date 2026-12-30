/** Turns what Claude Code asks into approvals, and the answers back. */

import { existsSync } from "node:fs";
import type {
  ApprovalAnswer,
  ApprovalRequest,
  ApprovalResponse,
} from "../../contract/index.js";
import {
  ALLOW,
  ALLOW_LONGER,
  allowOptions,
  DENY,
  SKIP,
} from "../approval-options.js";
import { diffText, limitText } from "../text.js";
import { asRecord, asRecords, asText, type Json } from "./json.js";
import { fileChange, shellCommand, toolLabel } from "./tool-items.js";

type Question = Pick<ApprovalRequest, "kind" | "title" | "subject" | "detail">;

/** `request` is the body of a "can_use_tool" control request. */
export function approvalFor(id: string, request: Json): ApprovalRequest {
  const tool = asText(request.tool_name);
  const input = asRecord(request.input);
  if (tool === "AskUserQuestion") {
    return {
      id,
      kind: "question",
      title: "Input requested",
      options: [SKIP],
      questions: asRecords(input.questions).map((question, index) => ({
        id: String(index),
        text: asText(question.question),
        options: asRecords(question.options).map(
          ({ label, description }, option) => ({
            id: String(option),
            label: asText(label),
            description: asText(description) || undefined,
          }),
        ),
        multiSelect: question.multiSelect === true,
        allowsText: true,
      })),
    };
  }

  const rules = sessionRules(request);
  const { detail, ...question } = questionFor(tool, input);
  // The process, and with it this permission, ends with the turn.
  const longer = rules.length > 0 ? "Turn" : undefined;
  const options = allowOptions(question.kind, longer);
  const details = [
    detail,
    asText(request.decision_reason),
    request.agent_id ? "A subagent asks for this." : "",
    longer
      ? `"${options.at(-1)!.label}" also covers ${rules.map(ruleText).join(", ")}.`
      : "",
  ];
  return {
    id,
    ...question,
    detail: details.filter(Boolean).join("\n\n") || undefined,
    options,
  };
}

function questionFor(tool: string, input: Json): Question {
  const command = shellCommand(tool, input);
  if (command) {
    return {
      kind: "command",
      title: input.dangerouslyDisableSandbox
        ? "Run this command outside the sandbox?"
        : "Run this command?",
      subject: command,
      detail: asText(input.description),
    };
  }
  const change = fileChange(tool, input);
  if (change) {
    const path = change.path ?? "";
    const replaces = tool === "Write" && existsSync(path);
    return {
      kind: "file_change",
      title: replaces
        ? "Replace this file?"
        : tool === "Write"
          ? "Create this file?"
          : "Change this file?",
      subject: path,
      detail: [
        input.replace_all ? "Every occurrence is replaced." : "",
        diffText(change.diff ?? []),
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  switch (tool) {
    case "Read":
      return {
        kind: "file_access",
        title: "Allow read access to this path:",
        subject: asText(input.file_path),
      };
    case "WebFetch":
      return {
        kind: "tool",
        title: "Allow web access to:",
        subject: asText(input.url),
      };
    case "ExitPlanMode":
      return {
        kind: "tool",
        title: "Let the agent carry out its plan?",
        detail:
          limitText(asText(input.plan)) ||
          "It wrote the plan to a file just before this.",
      };
    default:
      return {
        kind: "tool",
        title: "Allow tool access:",
        subject: toolLabel(tool),
        detail: limitText(JSON.stringify(input, null, 2)),
      };
  }
}

/**
 * Suggested rules that end with the process. Other suggestions would let the
 * whole session do more, or write to the human's settings files.
 */
function sessionRules(request: Json): Json[] {
  return asRecords(request.permission_suggestions).filter(
    ({ type, behavior, destination }) =>
      type === "addRules" && behavior === "allow" && destination === "session",
  );
}

const ruleText = ({ rules }: Json): string =>
  asRecords(rules)
    .map(({ toolName, ruleContent }) =>
      ruleContent
        ? `${asText(toolName)}(${asText(ruleContent)})`
        : asText(toolName),
    )
    .join(", ");

/** Throws when the response does not fit the request. */
export function permissionFor(request: Json, response: ApprovalResponse): Json {
  const input = asRecord(request.input);
  const isQuestion = request.tool_name === "AskUserQuestion";
  if (isQuestion && "answers" in response) {
    const answers = answersTo(input, response.answers);
    return { behavior: "allow", updatedInput: { ...input, answers } };
  }

  const optionId = "optionId" in response ? response.optionId : undefined;
  if (isQuestion) {
    if (optionId !== SKIP.id)
      throw new Error("Choose one of the offered options.");
    return { behavior: "deny", message: "The user skipped this question." };
  }
  switch (optionId) {
    case DENY:
      return {
        behavior: "deny",
        message:
          "The user did not allow this. Do not try to do the same in another way.",
      };
    case ALLOW:
      return { behavior: "allow", updatedInput: input };
    case ALLOW_LONGER: {
      const updatedPermissions = sessionRules(request);
      if (updatedPermissions.length > 0) {
        return { behavior: "allow", updatedInput: input, updatedPermissions };
      }
    }
  }
  throw new Error("Choose one of the offered options.");
}

/** Porta answers this itself, because the human cannot know such an ID. */
export const permissionToWrite = (input: Json, isAllowed: boolean): Json =>
  isAllowed
    ? { behavior: "allow", updatedInput: input }
    : {
        behavior: "deny",
        message:
          "Porta only passes on text to a subagent of this session, by its ID.",
      };

/** Claude Code expects the labels, or free text in their place. */
function answersTo(
  input: Json,
  given: ApprovalAnswer[],
): Record<string, string> {
  return Object.fromEntries(
    asRecords(input.questions).map((question, index) => {
      const answer = given.find(
        ({ questionId }) => questionId === String(index),
      );
      const labels = asRecords(question.options)
        .filter((_, option) => answer?.optionIds.includes(String(option)))
        .map(({ label }) => asText(label));
      const text = [...labels, answer?.text?.trim()].filter(Boolean).join(", ");
      if (!text) throw new Error("Answer every question, or skip them.");
      return [asText(question.question), text];
    }),
  );
}
