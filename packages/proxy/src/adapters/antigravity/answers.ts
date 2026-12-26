/** Passes the human's answers on, but only to the requests they are for. */

import { isRecoverableStepError } from "../../step-recovery.js";
import {
  InvalidApprovalError,
  buildInteraction,
  requestIn,
  requestPosition,
} from "./approvals.js";
import { answerInteraction, askOwner } from "./conversations.js";
import { stepsToItems } from "./items.js";

/**
 * Antigravity goes by the position of a step. After an undo, another request can
 * be there, and it would take this answer for its own. So this first looks
 * whether the step still asks for what the human saw.
 */
export async function answerRequest(
  cascadeId: string,
  approvalId: unknown,
  response: unknown,
  targetApp?: string,
): Promise<unknown> {
  const interaction = buildInteraction(approvalId, response);
  const position = requestPosition(approvalId);
  try {
    const { steps = [] } = await askOwner<{ steps?: unknown[] }>(
      "GetCascadeTrajectorySteps",
      { cascadeId, stepOffset: position },
      targetApp,
    );
    const [item] = stepsToItems(steps.slice(0, 1), { offset: position });
    const request = item && requestIn(item);
    const isOpen = request?.id === approvalId && !!request?.options.length;
    if (!isOpen) throw requestGone();
  } catch (err) {
    // A later step that cannot be sent hides this one as well, but the agent
    // still waits for the answer.
    if (!isRecoverableStepError(err)) throw err;
  }
  return answerInteraction(cascadeId, interaction, targetApp);
}

export const requestGone = () =>
  new InvalidApprovalError(
    "This request is not open any more. Look at the conversation again before you answer.",
  );
