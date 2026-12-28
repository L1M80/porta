/**
 * The turns of a session, read from its transcript.
 *
 * Each entry names the one that it follows. When several entries follow the same
 * one, the session forks into several sides. There are two reasons for that:
 *
 * - The human goes back to an earlier message in Claude Code and writes another
 *   one. They have given up the old side.
 * - Two clients have the session open, and each goes on after the last message
 *   that it knows of. Nobody has given up anything, so both sides count.
 *
 * Claude Code goes on with one of the sides. That is the main side. The turns
 * that count on the other sides are beside it: Claude does not know them.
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
import { isHeadless } from "./open-sessions.js";

export interface Turn extends SessionTurn {
  /** Why the turn failed. */
  error?: string;
  /** The client that wrote the prompt. */
  writer: string;
  /** No other turn follows on its side. */
  isLast: boolean;
  /** Not on the main side, or at least its answer is not. */
  isBeside: boolean;
  /** Counted from the end of the file. */
  position: number;
}

/**
 * All turns that count, oldest first. Reads back from the end of the file until
 * these are enough and it is clear for each of them which side it is on. When a
 * window has worked alone for a long time, that can take the whole file, because
 * the note about the main side is far back then, or there is none.
 */
export async function readTurns(
  path: string,
  isEnough: (turns: Turn[]) => boolean,
): Promise<Turn[]> {
  const tree = new Tree(await pointToResume(path));
  for await (const lines of linesBackwards(path)) {
    for (const line of lines) {
      const entry = line.includes('"uuid"') && parseLine(line.toString("utf8"));
      if (entry) tree.add(entry);
    }
    if (tree.isSettled && isEnough(tree.turns)) break;
  }
  return tree.turns;
}

/**
 * The last entry that a client had when it stopped. The main side ends there, or
 * with the newest message when that is on the same side.
 */
async function pointToResume(path: string): Promise<string | undefined> {
  for await (const lines of linesBackwards(path)) {
    for (const line of lines) {
      if (!line.includes('"last-prompt"')) continue;
      const entry = parseLine(line.toString("utf8"));
      if (entry?.type === "last-prompt")
        return asText(entry.leafUuid) || undefined;
    }
  }
  return undefined;
}

/**
 * When the last run got its prompt, in milliseconds. Zero when the human has
 * gone on in a window since then, or when there was no run.
 */
export async function lastRunAt(path: string): Promise<number> {
  for await (const lines of linesBackwards(path)) {
    for (const line of lines) {
      const entry = line.includes('"uuid"') && parseLine(line.toString("utf8"));
      if (!entry || !isMessage(entry)) continue;
      if (!isHeadless(entry)) return 0;
      if (promptOf(entry)) return Date.parse(asText(entry.timestamp)) || 0;
    }
  }
  return 0;
}

const isMessage = ({ type, subtype, isSidechain }: Json) =>
  (type === "user" || type === "assistant" || subtype === "local_command") &&
  !isSidechain;

/** The entries of a session, added from the newest to the oldest. */
class Tree {
  /** The main side, once it is known. */
  private main: Side | undefined;
  /** The side of the newest message. */
  private newest: Side | undefined;
  /** Those that have not met another one at a fork yet. */
  private sides: Side[] = [];
  private readonly beside: Turn[] = [];
  private position = 0;

  constructor(private readonly point: string | undefined) {}

  /** Whether it is clear for all turns so far which side they are on. */
  get isSettled(): boolean {
    const main = this.point === undefined ? this.newest : this.main;
    return this.sides.every((side) => side === main);
  }

  get turns(): Turn[] {
    const main = this.main ?? this.newest;
    // The human can also go back to before the first message. A side that breaks
    // off elsewhere is left out: nobody can tell whether Claude knows of it.
    const found = this.sides.filter(({ wanted }) => wanted === main?.wanted);
    const others = found.filter((side) => side !== main);
    return [
      ...(main?.turns ?? []),
      ...this.beside,
      ...others.flatMap((side) => besideFrom(side, found)),
    ].sort((a, b) => b.position - a.position);
  }

  add(entry: Json): void {
    const id = asText(entry.uuid);
    if (!id) return;
    const found = this.sides.filter(({ wanted }) => wanted === id);
    const isPoint = id === this.point;
    if (found.length === 0 && !isPoint && !isMessage(entry)) return;

    const main = this.main ?? this.newest;
    const side =
      found.find((each) => each === main) ??
      ((!isPoint && found[0]) || this.begin());
    if (isPoint) this.main = side;
    this.newest ??= side;
    for (const other of found) {
      if (other === side) continue;
      this.sides = this.sides.filter((each) => each !== other);
      this.beside.push(...besideFrom(other, found));
      side.takeRest(other);
    }
    this.position++;
    side.add(entry, this.position);
  }

  private begin(): Side {
    const side = new Side();
    this.sides.push(side);
    return side;
  }
}

/**
 * The turns that count on a side that is not the main one.
 *
 * In the file, going back differs from a split only in who wrote: the client
 * that began this side has begun a newer one at the same fork. What this client
 * showed of the side is given up, so everything up to the last turn that the
 * human wrote in it. What another client added after that still counts. Nobody
 * can go back in a run.
 *
 * @param all The sides that begin at the same fork.
 */
function besideFrom(side: Side, all: Side[]): Turn[] {
  const { writer, position, turns } = side;
  const isGivenUp =
    !isHeadless({ entrypoint: writer }) &&
    all.some((each) => each.writer === writer && each.position < position);
  const lastShown = turns.findIndex((turn) => turn.writer === writer);
  const left = isGivenUp && lastShown >= 0 ? turns.slice(0, lastShown) : turns;
  return left.map((turn) => ({ ...turn, isBeside: true }));
}

class Side {
  /** The entry before the last one that was added. Empty at the beginning. */
  wanted = "";
  /** The client that wrote the last one. Older versions did not note it. */
  writer = "";
  /** Where the last one is, counted from the end of the file. */
  position = 0;
  /** Newest first. */
  readonly turns: Turn[] = [];
  /** What follows the prompt that comes next. */
  private reply = new Reply(true);

  add(entry: Json, position: number): void {
    this.wanted = asText(entry.parentUuid) || asText(entry.logicalParentUuid);
    this.writer = asText(entry.entrypoint);
    this.position = position;
    const prompt = promptOf(entry);
    if (!prompt) {
      this.reply.add(entry);
      return;
    }
    const { reply } = this;
    if (!prompt.isCommand || !reply.isEmpty) {
      const id = asText(entry.uuid);
      const parts = [prompt, ...reply.additions];
      this.turns.push({
        id,
        promptId: id,
        startedAt: asText(entry.timestamp) || undefined,
        prompt: parts
          .map(({ text }) => text)
          .filter(Boolean)
          .join("\n\n"),
        ...countMissing(parts.flatMap(({ images }) => images)),
        answer: reply.answer,
        status: reply.status,
        error: reply.error,
        writer: this.writer,
        isLast: reply.isLast,
        isBeside: reply.isBeside,
        position,
      });
    }
    this.reply = new Reply(this.turns.length === 0);
  }

  /**
   * The fork can be in the middle of a turn. When this side went on with the
   * next prompt there, only the other one has the answer.
   */
  takeRest({ reply }: Side): void {
    if (!this.reply.isEmpty || !reply.hasText) return;
    this.reply = reply;
    reply.isBeside = true;
  }
}

/** What came after a prompt, collected from the end. */
class Reply {
  isEmpty = true;
  /** The main side has the prompt, but not this. */
  isBeside = false;
  error: string | undefined;
  /** What the human wrote after the prompt. */
  readonly additions: Prompt[] = [];
  private readonly texts: string[] = [];
  /** Earlier text was written on the way to the answer. */
  private isComplete = false;
  private isInterrupted = false;
  private stopReason = "";
  private output = "";

  /** @param isLast No other turn follows. */
  constructor(readonly isLast: boolean) {}

  get answer(): string {
    return this.isEmpty ? this.output : this.texts.join("\n\n");
  }

  get hasText(): boolean {
    return this.texts.some(Boolean);
  }

  get status(): Turn["status"] {
    if (this.error !== undefined) return "failed";
    if (this.isInterrupted || this.stopReason === "tool_use")
      return "interrupted";
    if (this.stopReason || (this.isEmpty && this.output)) return "completed";
    // Older versions did not store why a message ended. When the human went
    // on after it, it was the answer.
    return !this.isLast && this.texts.length > 0 ? "completed" : "interrupted";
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
}
