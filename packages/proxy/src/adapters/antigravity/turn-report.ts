/** Passes on what the steps of one turn show: work, requests and text. */

import { isDeepStrictEqual } from "node:util";
import type {
  ActivityItem,
  ApprovalRequest,
  ApprovalResponse,
  ItemStatus,
  TranscriptItem,
} from "../../contract/index.js";
import { RPCError } from "../../rpc.js";
import type { RunEmitter } from "../run-emitter.js";
import { limitDiff, limitText } from "../text.js";
import { AdapterError } from "../types.js";
import { requestIn } from "./approvals.js";
import { stepsToItems } from "./items.js";
import { WAITING, isOver, toolSummary, type NativeStep } from "./steps.js";
import type { NativeTurn } from "./turns.js";

/** How long the Language Server may still show a request that was answered. */
const ANSWERED_MS = 5_000;

const BUSY = new Set<ItemStatus | undefined>([
  "queued",
  "pending",
  "generating",
  "running",
  "waiting",
]);

interface OpenRequest {
  answeredAt?: number;
  /** An answer that Antigravity may have got, although it did not say so. */
  unconfirmed?: ApprovalResponse;
}

export class TurnReport {
  /** Activities as they were last reported, by ID. */
  private readonly shown = new Map<string, ActivityItem>();
  /** What the steps ask right now, by the ID of the request. */
  private readonly requests = new Map<string, OpenRequest>();

  constructor(private readonly emitter: RunEmitter) {}

  get isWaiting(): boolean {
    return this.requests.size > 0;
  }

  /**
   * Returns true when the agent goes on with something it had asked.
   *
   * @param isAnswered The last text is the answer, whatever else comes with it.
   */
  update({ index, steps }: NativeTurn, isAnswered = false): boolean {
    const items = stepsToItems(steps, { offset: index, asWork: true });
    const lateOutput = new Map<string | undefined, string>();
    const superseded = new Set<number>();
    let lastText = -1;
    items.forEach((item, position) => {
      if (item.kind === "command_output")
        lateOutput.set(item.commandId, item.output);
      if (item.kind === "agent_message" && item.text !== "")
        lastText = position;
      if (item.kind === "user_message" && lastText >= 0) {
        // An answer overtaken by live input is not a progress announcement.
        if (!goesOnAfter(steps[lastText], items.slice(lastText + 1, position)))
          superseded.add(lastText);
        lastText = -1;
      }
    });
    // The agent also writes something on the way to its answer.
    const isInterim =
      !isAnswered &&
      lastText >= 0 &&
      goesOnAfter(steps[lastText], items.slice(lastText + 1));
    const answerAt = isInterim ? -1 : lastText;

    items.forEach((item, position) => {
      const activity = toActivity(
        item,
        position === answerAt || superseded.has(position),
        lateOutput,
      );
      if (activity) this.show(`step-${index + position}`, activity);
    });
    const answer = items[answerAt];
    this.emitter.setDraft(answer?.kind === "agent_message" ? answer.text : "");

    return this.updateRequests(
      items.flatMap((item, position) =>
        steps[position].status === WAITING
          ? [requestOf(item, steps[position], index + position)]
          : [],
      ),
    );
  }

  /** Marks a request as answered while `send` passes the answer on. */
  async answer(
    approvalId: string,
    response: ApprovalResponse,
    send: () => Promise<unknown>,
  ): Promise<void> {
    const request = this.requests.get(approvalId);
    if (!request || request.answeredAt !== undefined) {
      throw new AdapterError("agent_error", "This request is no longer open.");
    }
    request.answeredAt = Date.now();
    try {
      await send();
    } catch (err) {
      request.answeredAt = undefined;
      if (err instanceof RPCError && err.code === "unavailable")
        request.unconfirmed = response;
      if (!this.requests.has(approvalId))
        this.reportClosed(approvalId, request);
      throw err;
    }
  }

  /** The agent stopped in the middle, whatever the steps last showed. */
  breakOff(status: "canceled" | "interrupted"): void {
    this.requests.clear();
    for (const [id, item] of this.shown) {
      if (BUSY.has(item.status)) this.show(id, { ...item, status });
    }
  }

  private show(id: string, item: ActivityItem): void {
    if (isDeepStrictEqual(this.shown.get(id), item)) return;
    this.shown.set(id, item);
    this.emitter.emit({ type: "activity", id, item });
  }

  private updateRequests(waiting: ApprovalRequest[]): boolean {
    for (const request of waiting) {
      const known = this.requests.get(request.id);
      if (known && !isOverdue(known.answeredAt)) continue;
      this.requests.set(request.id, {});
      this.emitter.emit({ type: "approval", request });
    }

    const ids = new Set(waiting.map(({ id }) => id));
    const settled = [...this.requests].filter(([id]) => !ids.has(id));
    for (const [approvalId, request] of settled) {
      this.requests.delete(approvalId);
      if (request.answeredAt === undefined)
        this.reportClosed(approvalId, request);
    }
    return settled.length > 0;
  }

  private reportClosed(approvalId: string, request: OpenRequest): void {
    const { unconfirmed: response } = request;
    this.emitter.emit({ type: "approval_closed", approvalId, response });
  }
}

/** Whether the agent uses a tool after a text, or thinks about what is next. */
function goesOnAfter(text: NativeStep, later: TranscriptItem[]): boolean {
  if (!isOver(text)) return false;
  if (text.plannerResponse?.toolCalls?.length) return true;
  return later.some(({ kind }) => kind !== "hidden" && kind !== "error");
}

/** The answer had no effect, so the human has to give it again. */
function isOverdue(answeredAt: number | undefined): boolean {
  return answeredAt !== undefined && Date.now() - answeredAt > ANSWERED_MS;
}

function toActivity(
  item: TranscriptItem,
  isAnswer: boolean,
  lateOutput: Map<string | undefined, string>,
): ActivityItem | undefined {
  const isBusy = BUSY.has(item.status);
  switch (item.kind) {
    case "agent_message": {
      // The run says itself what went wrong.
      const { error: _error, ...message } = item;
      // The draft shows the answer.
      const text = isAnswer ? "" : item.text;
      if (isBusy || !(text || item.reasoning?.trim())) return undefined;
      return { ...message, text };
    }
    case "command": {
      const { approval: _approval, ...command } = item;
      const output = lateOutput.get(item.commandId) ?? item.output;
      // While it grows, every poll would send all of it again.
      return {
        ...command,
        output: output && !isBusy ? limitText(output) : undefined,
      };
    }
    case "file_change":
      return { ...item, diff: item.diff && limitDiff(item.diff) };
    case "subagent":
    case "tool":
      return item;
    default:
      return undefined;
  }
}

/** What a step asks that waits for the human. */
export function requestOf(
  item: TranscriptItem,
  step: NativeStep,
  position: number,
): ApprovalRequest {
  const request = requestIn(item);
  if (request && request.options.length > 0) return request;
  // Otherwise the agent would just stop, and nobody would know why.
  return {
    id: request?.id ?? `step-${position}`,
    kind: "tool",
    title: "Antigravity is waiting for your answer:",
    subject:
      request?.subject ?? toolSummary(step) ?? step.metadata?.toolCall?.name,
    options: [],
  };
}
