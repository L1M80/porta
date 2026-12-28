import {
  toRunError,
  type RunEvent,
  type RunListener,
  type RunResult,
} from "./types.js";

/**
 * Keeps the promises that `AgentAdapter.startRun` makes: "session" before
 * "accepted", each reported once per value, exactly one "finished", and
 * nothing after it. It also remembers the draft, so an adapter that stops in
 * the middle can still report the partial text.
 */
export class RunEmitter {
  private readonly listener: RunListener;
  private sessionId: string | undefined;
  private accepted = false;
  private ended = false;
  /** Unknown at first: the listener can still have one from before. */
  private hint: string | undefined;
  private draftText = "";

  constructor(listener: RunListener) {
    this.listener = listener;
  }

  get finished(): boolean {
    return this.ended;
  }

  /** True once the prompt must not be sent again. */
  get promptAccepted(): boolean {
    return this.accepted;
  }

  get draft(): string {
    return this.draftText;
  }

  emit(event: Exclude<RunEvent, { type: "finished" }>): void {
    if (this.ended) return;
    if (event.type === "session") {
      if (this.sessionId === event.nativeSessionId) return;
      this.sessionId = event.nativeSessionId;
    } else if (event.type === "accepted") {
      if (this.accepted) return;
      this.accepted = true;
    } else if (event.type === "hint") {
      if (this.hint === event.text) return;
      this.hint = event.text;
    } else if (event.type === "draft") {
      const next = this.draftText.slice(0, event.offset) + event.text;
      if (next === this.draftText) return;
      this.draftText = next;
    }
    this.listener(event);
  }

  /** Replaces the draft, sending only what changed at the end. */
  setDraft(text: string): void {
    let offset = 0;
    const shared = Math.min(text.length, this.draftText.length);
    while (offset < shared && text[offset] === this.draftText[offset]) offset++;
    this.emit({ type: "draft", offset, text: text.slice(offset) });
  }

  appendDraft(text: string): void {
    if (text) {
      this.emit({ type: "draft", offset: this.draftText.length, text });
    }
  }

  finish(result: RunResult): void {
    if (this.ended) return;
    this.ended = true;
    this.listener({ type: "finished", result });
  }

  /** Finishes as failed and keeps the text written so far. */
  fail(err: unknown): void {
    this.finish({
      status: "failed",
      text: this.draftText,
      error: toRunError(err),
    });
  }
}
