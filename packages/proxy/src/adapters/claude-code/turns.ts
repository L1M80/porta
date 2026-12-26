/**
 * The turns of a session, read from its transcript.
 *
 * The entries form a tree: going back to an earlier message in Claude Code
 * starts a new branch, and the old one stays in the file. The conversation is
 * the branch that ends in the newest message, so it is followed from there to
 * its beginning.
 */

import { countMissing } from "../turn-images.js";
import type { SessionTurn } from "../types.js";
import { linesBackwards } from "./backward-lines.js";
import {
  additionOf,
  commandOutput,
  isAnswer,
  isInterruption,
  isNotification,
  isToolResult,
  promptOf,
  type Prompt,
} from "./entries.js";
import {
  asRecord,
  asText,
  contentBlocks,
  parseLine,
  textOf,
  type Json,
} from "./json.js";

export interface Turn extends SessionTurn {
  /** Why the turn failed. */
  error?: string;
}

/** Newest first. Reads no further than the caller asks for. */
export async function* turnsBackwards(path: string): AsyncGenerator<Turn> {
  let reply = new Reply();
  let isNewest = true;
  for await (const entry of entriesBackwards(path)) {
    const prompt = promptOf(entry);
    if (prompt && !(prompt.isCommand && reply.isEmpty)) {
      const id = asText(entry.uuid);
      const parts = [prompt, ...reply.additions];
      yield {
        id,
        promptId: id,
        startedAt: asText(entry.timestamp) || undefined,
        prompt: parts
          .map(({ text }) => text)
          .filter(Boolean)
          .join("\n\n"),
        ...countMissing(parts.flatMap(({ images }) => images)),
        answer: reply.answer,
        status: reply.status(isNewest),
        error: reply.error,
      };
      isNewest = false;
    }
    if (prompt) reply = new Reply();
    else reply.add(entry);
  }
}

/** What the conversation consists of, newest first. */
async function* entriesBackwards(path: string): AsyncGenerator<Json> {
  /** ID of the entry that comes before the last one that was read. */
  let wanted: string | undefined;
  for await (const lines of linesBackwards(path)) {
    for (const line of lines) {
      if (wanted !== undefined && !line.includes(wanted)) continue;
      const entry = parseLine(line.toString("utf8"));
      if (!entry) continue;
      if (wanted === undefined ? !isMessage(entry) : entry.uuid !== wanted)
        continue;
      yield entry;
      wanted = asText(entry.parentUuid) || asText(entry.logicalParentUuid);
      if (!wanted) return;
    }
  }
}

const isMessage = ({ type, subtype, isSidechain }: Json) =>
  (type === "user" || type === "assistant" || subtype === "local_command") &&
  !isSidechain;

/** What came after a prompt, collected from the end. */
class Reply {
  isEmpty = true;
  error: string | undefined;
  /** What the human wrote after the prompt. */
  readonly additions: Prompt[] = [];
  private readonly texts: string[] = [];
  /** Earlier text was written on the way to the answer. */
  private isComplete = false;
  private isInterrupted = false;
  private stopReason = "";
  private output = "";

  get answer(): string {
    return this.isEmpty ? this.output : this.texts.join("\n\n");
  }

  add(entry: Json): void {
    const addition = additionOf(entry);
    if (addition) this.additions.unshift(addition);
    this.output ||= commandOutput(entry);
    if (isAnswer(entry)) {
      this.addMessage(
        asRecord(entry.message),
        entry.isApiErrorMessage === true,
      );
    } else if (isInterruption(entry)) {
      this.isInterrupted = true;
      this.isEmpty = false;
    } else if (isToolResult(entry)) {
      this.isComplete = true;
    } else if (isNotification(entry)) {
      // It started another turn. The text before it is an answer of its own.
      this.isComplete = false;
    }
  }

  private addMessage(message: Json, isError: boolean): void {
    const blocks = contentBlocks(message);
    if (this.isEmpty) {
      this.isEmpty = false;
      this.stopReason = asText(message.stop_reason);
      if (isError) this.error = textOf(blocks);
    }
    if (isError) return;
    for (const block of blocks.reverse()) {
      if (block.type === "tool_use") this.isComplete = true;
      if (block.type === "text" && !this.isComplete)
        this.texts.unshift(asText(block.text));
    }
  }

  status(isNewest: boolean): Turn["status"] {
    if (this.error !== undefined) return "failed";
    if (this.isInterrupted || this.stopReason === "tool_use")
      return "interrupted";
    if (this.stopReason || (this.isEmpty && this.output)) return "completed";
    // Older versions did not store why a message ended. When the human went
    // on after it, it was the answer.
    return !isNewest && this.texts.length > 0 ? "completed" : "interrupted";
  }
}
