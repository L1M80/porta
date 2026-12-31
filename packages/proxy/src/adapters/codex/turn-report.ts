/** Passes on what Codex says about one turn, and remembers the answer. */

import type { ActivityItem, TokenUsage } from "../../contract/index.js";
import type { RunEmitter } from "../run-emitter.js";
import { toActivity, type Activity } from "./items.js";
import { answerOf } from "./messages.js";
import type { ThreadItem, TokenCount } from "./protocol.js";
import { Subagents } from "./subagents.js";

type AgentMessage = Extract<ThreadItem, { type: "agentMessage" }>;
type Usage = Omit<TokenUsage, "estimated">;

export class TurnReport {
  readonly subagents = new Subagents((id, item) =>
    this.emitter.emit({ type: "activity", id, item }),
  );
  private readonly items = new Map<string, ThreadItem>();
  /** Activity that was last reported as running. */
  private readonly running = new Map<string, ActivityItem>();
  /** The newest message. It is the answer, unless another one follows. */
  private newest: { message: AgentMessage; done: boolean } | undefined;
  /** By session, because a subagent has one of its own. */
  private readonly usage = new Map<string, { before: Usage; used: Usage }>();

  constructor(
    private readonly emitter: RunEmitter,
    /** The start of the turn was missed, and with it some of its usage. */
    private readonly joinedLate = false,
  ) {}

  /** An item was started, or is `done`. */
  update(item: ThreadItem, done: boolean): void {
    this.items.set(item.id, item);
    if (item.type !== "agentMessage") {
      this.show(item, done);
      return;
    }
    const earlier = this.newest;
    if (earlier && earlier.message.id !== item.id) {
      // Codex starts over when it lost the model in the middle of a message.
      if (!earlier.done) this.items.delete(earlier.message.id);
      else if (earlier.message.phase !== "commentary")
        this.show(earlier.message, true);
    }
    this.newest = { message: item, done };
    const isStep = done && item.phase === "commentary";
    this.emitter.setDraft(isStep ? "" : item.text);
    if (isStep) this.show(item, true);
  }

  /** Codex tells about a step before it asks whether it may take it. */
  setWaiting(itemId: string, isWaiting: boolean): void {
    const status = isWaiting ? "waiting" : "running";
    for (const [id, item] of this.running) {
      // A change has a step for each of its files.
      if (id === itemId || id.startsWith(`${itemId}/`))
        this.emitter.emit({ type: "activity", id, item: { ...item, status } });
    }
  }

  /** The item of a call that has no result yet. */
  openCall(server: string, tool: string): string | undefined {
    for (const item of this.items.values()) {
      if (
        item.type === "mcpToolCall" &&
        item.status === "inProgress" &&
        item.server === server &&
        item.tool === tool
      )
        return item.id;
    }
  }

  write(itemId: string, text: string): void {
    const message = this.items.get(itemId);
    // Whoever joins in the middle of a message gets its text when it is done.
    if (message?.type !== "agentMessage") return;
    message.text += text;
    this.emitter.appendDraft(text);
  }

  /** Codex counts all that a session ever used, also before this turn. */
  use(threadId: string, total: TokenCount, lastRequest: TokenCount): void {
    const usage = usageOf(total);
    const before =
      this.usage.get(threadId)?.before ?? subtract(usage, usageOf(lastRequest));
    this.usage.set(threadId, { before, used: subtract(usage, before) });
    this.emitter.emit({
      type: "usage",
      usage: {
        ...sum([...this.usage.values()].map(({ used }) => used)),
        ...(this.joinedLate ? { estimated: true } : {}),
      },
    });
  }

  answer(complete: boolean, finalOnly = false): string {
    return answerOf(this.items.values(), complete, finalOnly);
  }

  /**
   * Codex does not report the end of what it breaks off. Returns the commands
   * among that.
   */
  settle(status: "canceled" | "interrupted"): string[] {
    if (this.newest?.message.phase === "commentary" && !this.newest.done) {
      this.show(this.newest.message, false);
    }
    const left = [...this.running];
    this.running.clear();
    for (const [id, item] of left) {
      if (item.kind === "subagent") this.subagents.breakOff(id, status);
      else
        this.emitter.emit({ type: "activity", id, item: { ...item, status } });
    }
    return left.flatMap(([, item]) =>
      item.kind === "command" ? [item.command] : [],
    );
  }

  private show(item: ThreadItem, done: boolean): void {
    let activities: Activity[];
    try {
      activities = toActivity(item, done);
    } catch {
      return; // A newer Codex can change its items. The answer matters more.
    }
    for (const { id, item: shown } of activities) {
      const activity =
        shown.kind === "subagent" ? this.subagents.add(id, shown) : shown;
      if (activity.status === "running") this.running.set(id, activity);
      else this.running.delete(id);
      this.emitter.emit({ type: "activity", id, item: activity });
    }
  }
}

/** Codex shows this as the total in its own clients. */
function usageOf(count: TokenCount): Usage {
  const { cachedInputTokens, outputTokens } = count;
  const inputTokens = count.inputTokens - cachedInputTokens;
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
}

function sum(counts: Usage[]): Usage {
  const all = (key: keyof Usage) =>
    counts.reduce((total, count) => total + count[key], 0);
  return {
    inputTokens: all("inputTokens"),
    outputTokens: all("outputTokens"),
    totalTokens: all("totalTokens"),
  };
}

function subtract(a: Usage, b: Usage): Usage {
  const rest = (key: keyof Usage) => Math.max(0, a[key] - b[key]);
  return {
    inputTokens: rest("inputTokens"),
    outputTokens: rest("outputTokens"),
    totalTokens: rest("totalTokens"),
  };
}
