/** Passes on what the steps of one turn show: work, requests and text. */

import { isDeepStrictEqual } from "node:util";
import type {
  ActivityItem,
  ApprovalRequest,
  ApprovalResponse,
  DiffLine,
  ItemStatus,
  TranscriptItem,
} from "../../contract/index.js";
import { RPCError } from "../../rpc.js";
import type { RunEmitter } from "../run-emitter.js";
import { AdapterError } from "../types.js";
import { requestIn } from "./approvals.js";
import { stepsToItems } from "./items.js";
import { WAITING, toolSummary, type NativeStep } from "./steps.js";
import type { NativeTurn } from "./turns.js";

/** Nobody reads more output or changed lines than this in a thread. */
const MAX_CHARS = 20_000;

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

  /** Returns true when the agent goes on with something it had asked. */
  update({ index, steps }: NativeTurn): boolean {
    const items = stepsToItems(steps, { offset: index, asWork: true });
    const lateOutput = new Map<string | undefined, string>();
    for (const item of items) {
      if (item.kind === "command_output")
        lateOutput.set(item.commandId, item.output);
    }
    const answerAt = items
      .map((item) => item.kind === "agent_message" && item.text !== "")
      .lastIndexOf(true);

    items.forEach((item, position) => {
      const activity = toActivity(item, position === answerAt, lateOutput);
      if (activity) this.show(`step-${index + position}`, activity);
    });
    const answer = items[answerAt];
    if (answer?.kind === "agent_message") this.emitter.setDraft(answer.text);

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
      const { status, createdAt, reasoning } = item;
      // The draft shows the answer.
      const text = isAnswer ? "" : item.text;
      if (isBusy || !(text || reasoning?.trim())) return undefined;
      return { kind: "agent_message", status, createdAt, text, reasoning };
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

function requestOf(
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
    detail: "Porta cannot pass this answer on. Give it in Antigravity.",
    options: [],
  };
}

/** Keeps both ends, because errors often come last. */
function limitText(text: string): string {
  const leftOut = text.length - MAX_CHARS;
  if (leftOut <= 0) return text;
  const half = MAX_CHARS / 2;
  const note = `[Porta left out ${leftOut.toLocaleString("en-US")} characters]`;
  return `${text.slice(0, half)}\n\n${note}\n\n${text.slice(-half)}`;
}

function limitDiff(lines: DiffLine[]): DiffLine[] {
  let room = MAX_CHARS;
  const end = lines.findIndex(({ text }) => (room -= text.length + 1) < 0);
  if (end < 0) return lines;
  const note = ` Porta left out ${lines.length - end} lines`;
  return [...lines.slice(0, end), { type: "hunk", text: note }];
}
