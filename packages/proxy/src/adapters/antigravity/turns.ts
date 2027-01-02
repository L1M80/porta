/** Groups the steps of a conversation into turns: a message and what came of it. */

import { createHash } from "node:crypto";
import type { UserMessageItem } from "../../contract/index.js";
import { liveInputKey } from "../live-input.js";
import type { StoredImage } from "../turn-images.js";
import { RUN_STATUS } from "./conversations.js";
import { UNKNOWN_PROBLEM, problemOf, stepsToItems } from "./items.js";
import {
  CANCELED,
  DONE,
  WAITING,
  isPlannerResponse,
  isUserMessage,
  type NativeStep,
} from "./steps.js";

export interface NativeTurn {
  /** The same on every read. */
  id: string;
  /** Position of the first step, which is the user's message. */
  index: number;
  steps: NativeStep[];
  /** Which live inputs are actually in this turn, in order of appearance. */
  steerIndices?: number[];
}

export type TurnOutcome =
  | { status: "running" | "completed" | "canceled" | "interrupted" }
  | { status: "failed"; message: string };

/**
 * Steps before the first message belong to a turn that started before `offset`.
 *
 * @param knownId A turn that is there even when its message cannot be read.
 */
export function splitTurns(
  offset: number,
  steps: NativeStep[],
  knownId?: string,
  steerKeys: string[] = [],
): NativeTurn[] {
  const turns: NativeTurn[] = [];
  // An interrupt can also be private input in Antigravity itself. Require
  // an exact, unused receipt for this turn, not just the interrupt flag.
  const remaining = [...steerKeys];
  steps.forEach((step, position) => {
    const index = offset + position;
    if (isUserMessage(step)) {
      const parent = turns.at(-1);
      const item =
        parent && remaining.length && step.metadata?.isInterruptingStep
          ? itemOf(step)
          : undefined;
      const match =
        parent && item
          ? remaining.indexOf(
              liveInputKey(parent.id, item.text, item.attachments),
            )
          : -1;
      if (parent && match >= 0) {
        // Keep the original indices, including for identical corrections.
        remaining[match] = "";
        (parent.steerIndices ??= []).push(match);
      } else turns.push({ id: turnId(index, step), index, steps: [] });
    } else if (knownId && step._corrupted && index === positionOf(knownId)) {
      turns.push({ id: knownId, index, steps: [] });
    }
    turns.at(-1)?.steps.push(step);
  });
  return turns;
}

/**
 * The position alone is not enough, because another message can take it after
 * an undo. The time of the message tells the two apart.
 */
function turnId(index: number, message: NativeStep): string {
  const { createdAt } = message.metadata ?? {};
  const hash = () =>
    createHash("sha256").update(textOf(message)).digest("hex").slice(0, 16);
  return turnIdAt(index, createdAt) ?? `${index}-${hash()}`;
}

/** The ID of a turn whose message is at this place and from this time. */
export function turnIdAt(
  index: number,
  createdAt: string | undefined,
): string | undefined {
  const time = isoTime(createdAt);
  return time && `${index}-${time}`;
}

export const positionOf = (turnId: string): number =>
  Number.parseInt(turnId, 10);

/** The ID says it as well, for a message that cannot be read. */
export function startOf({ id, steps: [message] }: NativeTurn) {
  return isoTime(
    message._corrupted
      ? id.slice(id.indexOf("-") + 1)
      : message.metadata?.createdAt,
  );
}

export function promptOf({ steps: [message] }: NativeTurn): string {
  return textOf(message);
}

const textOf = (message: NativeStep): string => itemOf(message)?.text ?? "";

function itemOf(message: NativeStep): UserMessageItem | undefined {
  const [item] = stepsToItems([message]);
  return item.kind === "user_message" ? item : undefined;
}

export function imagesOf({ steps: [message] }: NativeTurn): StoredImage[] {
  const { attachments = [] } = itemOf(message) ?? {};
  const others = (message.userInput?.media?.length ?? 0) - attachments.length;
  return [...attachments, ...Array<undefined>(others).fill(undefined)];
}

/** The last text of the agent. In a finished turn, that is its answer. */
export function answerOf({ steps }: NativeTurn): string {
  const texts = stepsToItems(
    steps.slice(Math.max(0, steps.map(isUserMessage).lastIndexOf(true))),
  ).flatMap((item) =>
    item.kind === "agent_message" && item.text ? [item.text] : [],
  );
  return texts.at(-1) ?? "";
}

/**
 * How a turn went, or that it still goes on.
 *
 * @param runStatus What the agent does now. It always works on the newest turn,
 *   so leave this out for an older one.
 */
export function outcomeOf(
  { steps }: NativeTurn,
  runStatus?: string,
): TurnOutcome {
  // The agent can rest while it waits for the human.
  const isWaiting =
    runStatus === RUN_STATUS.IDLE &&
    steps.some(({ status }) => status === WAITING);
  if (isWaiting || runStatus === RUN_STATUS.RUNNING)
    return { status: "running" };

  const lastResponse = steps.map(isPlannerResponse).lastIndexOf(true);
  const lastInput = steps.map(isUserMessage).lastIndexOf(true);
  const ending = steps.slice(Math.max(lastResponse, lastInput + 1, 1));
  const problem = ending.map(problemOf).find(Boolean);
  if (problem || runStatus === RUN_STATUS.ERROR)
    return { status: "failed", message: problem ?? UNKNOWN_PROBLEM };
  if (ending.some(({ status }) => status === CANCELED))
    return { status: "canceled" };

  // The agent answers when it has called its last tool.
  const response = steps.at(lastResponse);
  const isAnswer =
    lastResponse > Math.max(0, lastInput) &&
    response?.status === DONE &&
    !response.plannerResponse?.toolCalls?.length &&
    !ending.some(
      ({ metadata, _corrupted }) => metadata?.toolCall || _corrupted,
    );
  return { status: isAnswer ? "completed" : "interrupted" };
}

export function isoTime(time: string | undefined): string | undefined {
  const date = new Date(time ?? NaN);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
