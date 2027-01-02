import { isDeepStrictEqual } from "node:util";
import type { RunEvent } from "../adapters/types.js";
import { MAX_FRAME_BYTES } from "./link-protocol.js";

/** The final answer cannot be longer either. It has to fit into one frame. */
const MAX_DRAFT_CHARS = MAX_FRAME_BYTES;
/** Real agents need a small part of it, even for a whole day of work. */
const MAX_RUN_CHARS = 4 * MAX_FRAME_BYTES;
/** What even the smallest event costs in memory. */
const EVENT_CHARS = 500;
/** Of these, only the latest one is kept. The thread saves all the others. */
const REPLACED = new Set<RunEvent["type"]>(["draft", "activity", "usage"]);

/**
 * Where a run stands: the latest event for each thing that can change. It does
 * not grow with the length of an answer, and sending all of it again brings the
 * other end up to date, whatever that end has missed.
 */
export class RunState {
  private readonly latest = new Map<string, RunEvent>();
  /** Characters that this run takes up in memory or on the disk. */
  private size = 0;

  /** True when something must have gone wrong with the agent. */
  get isTooLarge(): boolean {
    const draft = this.latest.get("draft");
    return (
      this.size > MAX_RUN_CHARS ||
      (draft !== undefined && sizeOf(draft) > MAX_DRAFT_CHARS)
    );
  }

  /** Returns false when the event says nothing new. */
  apply(event: RunEvent): boolean {
    const key = keyOf(event);
    const before = this.latest.get(key);
    const after = event.type === "draft" ? wholeDraft(before, event) : event;
    if (isDeepStrictEqual(before, after)) return false;
    this.latest.set(key, after);
    this.size += sizeOf(after);
    if (before && REPLACED.has(before.type)) this.size -= sizeOf(before);
    return true;
  }

  /** The next event about this request is news, whatever it says. */
  forgetRequest(approvalId: string): void {
    this.latest.delete(requestKey(approvalId));
  }

  /** In the order in which each thing first appeared, so "finished" is last. */
  events(): RunEvent[] {
    return [...this.latest.values()];
  }
}

type DraftEvent = Extract<RunEvent, { type: "draft" }>;

function wholeDraft(
  before: RunEvent | undefined,
  event: DraftEvent,
): DraftEvent {
  const written = before?.type === "draft" ? before.text : "";
  return {
    type: "draft",
    offset: 0,
    text: written.slice(0, event.offset) + event.text,
  };
}

/** A draft changes with every word, so nobody should write it out each time. */
const sizeOf = (event: RunEvent): number =>
  event.type === "draft"
    ? event.text.length
    : EVENT_CHARS + JSON.stringify(event).length;

const requestKey = (approvalId: string) => `approval:${approvalId}`;

function keyOf(event: RunEvent): string {
  switch (event.type) {
    case "steer_started":
      return `steer_started:${event.promptId}`;
    case "activity":
      return `activity:${event.id}`;
    case "approval":
      return requestKey(event.request.id);
    // Takes the place of the request, so a replay never opens it again.
    case "approval_closed":
      return requestKey(event.approvalId);
    default:
      return event.type;
  }
}
