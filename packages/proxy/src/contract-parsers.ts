/** Checks untrusted data against the contract. */

import type {
  AccessLevel,
  ApprovalAnswer,
  ApprovalResponse,
  Attachment,
} from "./contract/index.js";
import {
  list,
  object,
  oneOf,
  optional,
  reject,
  text,
  type Parser,
} from "./parse.js";

export const attachment = object<Attachment>({ mimeType: text, data: text });

export const accessLevel = oneOf<AccessLevel>({ ask: true, edit: true });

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
