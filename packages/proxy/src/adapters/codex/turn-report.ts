/** Passes on what Codex says about one turn, and remembers the answer. */

import type { ActivityItem } from "../../contract/index.js";
import type { RunEmitter } from "../run-emitter.js";
import { toActivity, type Activity } from "./items.js";
import { answerOf } from "./messages.js";
import type { ThreadItem } from "./protocol.js";

type AgentMessage = Extract<ThreadItem, { type: "agentMessage" }>;

export class TurnReport {
  private readonly items = new Map<string, ThreadItem>();
  /** Activity that was last reported as running. */
  private readonly running = new Map<string, ActivityItem>();
  /** The newest message. It is the answer, unless another one follows. */
  private newest: { message: AgentMessage; done: boolean } | undefined;

  constructor(private readonly emitter: RunEmitter) {}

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
    this.emitter.setDraft(item.text);
    if (done && item.phase === "commentary") this.show(item, true);
  }

  write(itemId: string, text: string): void {
    const message = this.items.get(itemId);
    // Whoever joins in the middle of a message gets its text when it is done.
    if (message?.type !== "agentMessage") return;
    message.text += text;
    this.emitter.appendDraft(text);
  }

  answer(complete: boolean): string {
    return answerOf(this.items.values(), complete);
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
    for (const { id, item: activity } of activities) {
      if (activity.status === "running") this.running.set(id, activity);
      else this.running.delete(id);
      this.emitter.emit({ type: "activity", id, item: activity });
    }
  }
}
