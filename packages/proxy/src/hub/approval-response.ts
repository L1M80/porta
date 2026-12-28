import type { ApprovalResponse, ThreadApproval } from "../contract/index.js";
import { invalid } from "./errors.js";

/** Checks the human's choice against the request and names the outcome. */
export function readResponse(
  { request }: ThreadApproval,
  response: ApprovalResponse,
): Pick<ThreadApproval, "status" | "resolution"> {
  if ("optionId" in response) {
    const option = request.options.find(
      (entry) => entry.id === response.optionId,
    );
    if (!option) throw invalid("Choose one of the offered options.");
    const decision = option.intent === "allow" ? "allowed" : "denied";
    return {
      status: request.kind === "question" ? "answered" : decision,
      resolution: option.label,
    };
  }
  if (request.kind !== "question")
    throw invalid("Choose one of the offered options.");

  const answers = (request.questions ?? []).map((question) => {
    const answer = response.answers.find(
      (entry) => entry.questionId === question.id,
    );
    const chosen = question.options.filter((option) =>
      answer?.optionIds.includes(option.id),
    );
    return [...chosen.map((option) => option.label), answer?.text?.trim()]
      .filter(Boolean)
      .join(", ");
  });
  if (answers.some((answer) => !answer)) {
    throw invalid("Answer every question, or skip them.");
  }
  return { status: "answered", resolution: answers.join(" / ") };
}
