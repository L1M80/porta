/** Reads the steps of a conversation, one page or one window at a time. */

import type { TranscriptItem } from "../../contract/index.js";
import type { LSInstance } from "../../discovery.js";
import { messageTracker } from "../../message-tracker.js";
import { getStepCount } from "../../routing.js";
import {
  INVALID_UTF8_REASON,
  OVERSIZED_REASON,
  findNextValidOffset,
  isRecoverableStepError,
  oversizedStepOffset,
  placeholderStep,
} from "../../step-recovery.js";
import { fetchSteps } from "./conversations.js";
import { stepsToItems } from "./items.js";
import {
  isPlannerResponse,
  isSubagentMarker,
  type NativeStep,
} from "./steps.js";

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;

export interface StepRange {
  offset?: number;
  limit?: number;
  /** Start this many steps before the end instead of at `offset`. */
  tail?: number;
}

interface StepPage {
  steps: unknown[];
  offset: number;
  /** Length of the whole transcript, when the page needed it. */
  stepCount?: number;
}

export async function readStepPage(
  cascadeId: string,
  range: StepRange,
  targetApp?: string,
): Promise<StepPage> {
  let offset = Math.max(0, range.offset || 0);
  let size = DEFAULT_PAGE_SIZE;
  let stepCount: number | undefined;
  let instance: LSInstance | undefined;

  if (range.tail !== undefined) {
    // readOnly, because this instance is never used for changes. Conversations
    // that no Language Server has in memory yet need the wider search.
    const found = targetApp
      ? await getStepCount(cascadeId, undefined, true, targetApp)
      : await getStepCount(cascadeId, undefined, true);
    instance = found.instance;
    if (found.count > 0) {
      stepCount = found.count;
      offset = Math.max(0, stepCount - pageSize(range.tail));
      size = stepCount - offset;
    }
  }
  if (range.limit !== undefined) size = pageSize(range.limit);

  const steps: unknown[] = [];
  let next = offset;
  /** Puts placeholders for the next step and the others before `end`. */
  const skipTo = (end: number, reason: string) => {
    do {
      steps.push(placeholderStep(reason));
      next++;
    } while (next < end && steps.length < size);
  };

  while (steps.length < size) {
    try {
      const chunk = await fetchSteps(cascadeId, next, targetApp, instance);
      if (chunk.length === 0) break;
      steps.push(...chunk);
      next += chunk.length;
    } catch (err) {
      const oversized = oversizedStepOffset(err);
      if (oversized >= 0) {
        skipTo(oversized + 1, OVERSIZED_REASON);
      } else if (isRecoverableStepError(err)) {
        if (stepCount === undefined) {
          const found = await getStepCount(
            cascadeId,
            undefined,
            true,
            targetApp,
          );
          stepCount = found.count;
          instance ??= found.instance;
        }
        const valid = await findNextValidOffset(
          cascadeId,
          next + 1,
          stepCount,
          instance,
        );
        console.log(
          `Skipping corrupted range [${next}, ${valid - 1}] (${valid - next} steps)`,
        );
        skipTo(valid, INVALID_UTF8_REASON);
      } else {
        throw err;
      }
    }
  }

  return {
    steps: messageTracker.annotateSteps(
      cascadeId,
      offset,
      steps.slice(0, size),
    ),
    offset,
    stepCount,
  };
}

/** A size that makes no sense becomes the default. */
function pageSize(size: number): number {
  return size > 0 ? Math.min(size, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
}

/** How far before a window to look for the call behind a subagent marker. */
const LOOKBACK = 20;

/**
 * Translates the windows of one conversation, in the order they arrive.
 *
 * A subagent marker can need the planner response before it. When a window
 * starts between the two, the translator uses the windows it has seen, or
 * fetches the steps before the window.
 */
export class WindowTranslator {
  /** The last steps that went through here. */
  private seen: { offset: number; steps: unknown[] } = { offset: 0, steps: [] };

  constructor(
    private readonly cascadeId: string,
    private readonly targetApp?: string,
  ) {}

  /** Never rejects. Without the steps before it, a marker has no details. */
  async translate(offset: number, steps: unknown[]): Promise<TranscriptItem[]> {
    let before = this.seenBefore(offset);
    if (
      before.length < Math.min(offset, LOOKBACK) &&
      !before.some(isPlannerResponse) &&
      startsWithUnexplainedMarker(steps)
    ) {
      before = await this.fetchBefore(offset);
    }
    // The next window overlaps this one, and needs the steps before it as well.
    const known = [...before, ...steps].slice(-2 * LOOKBACK);
    this.seen = { offset: offset + steps.length - known.length, steps: known };
    return stepsToItems(steps, { offset, before });
  }

  /** The known steps right before this offset. None after a gap. */
  private seenBefore(offset: number): unknown[] {
    const count = offset - this.seen.offset;
    const followsOn = count >= 0 && count <= this.seen.steps.length;
    return followsOn ? this.seen.steps.slice(0, count) : [];
  }

  private async fetchBefore(offset: number): Promise<unknown[]> {
    const count = Math.min(offset, LOOKBACK);
    try {
      const { steps } = await readStepPage(
        this.cascadeId,
        { offset: offset - count, limit: count },
        this.targetApp,
      );
      if (steps.length === count) return steps;
    } catch {
      // Handled like a page that is too short.
    }
    // Empty steps explain nothing, but keep the next window from asking again.
    return Array.from({ length: count }, () => ({}));
  }
}

/** Whether a subagent marker comes before the first planner response. */
function startsWithUnexplainedMarker(steps: unknown[]): boolean {
  for (const step of steps as NativeStep[]) {
    if (isPlannerResponse(step)) return false;
    if (isSubagentMarker(step) && !step.metadata?.toolCall) return true;
  }
  return false;
}
