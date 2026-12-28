/**
 * The way to a session that another Codex client has open.
 *
 * Only one process at a time can go on with a session, and a client keeps each
 * session that it has shown. But every session has a queue on the disk that all
 * processes can use. The one that has the session open looks there every ten
 * seconds, and starts a turn when nothing else is going on. Its own settings
 * count for that turn. After a stop, it waits until its user has gone on.
 */

import { toRunError } from "../types.js";
import { TooOldError, type CodexConnection } from "./connection.js";
import { hasPrompt, isTurnOf, type TurnIds } from "./messages.js";
import type { Page, QueuedPrompt, Turn } from "./protocol.js";
import { findTurn, hasEnded, newestTurn } from "./sessions.js";

/** Other turns can follow at once, so the newest one is not enough. */
const RECENT_TURNS = 10;
/** Codex notes the time of a turn in whole seconds, and clocks can jump. */
const TOLERANCE_MS = 3_000;

/** A prompt of Porta that another client can take. */
export class PassedPrompt {
  /** When the prompt was last in the queue, as far as Porta knows. */
  private seenAt = 0;

  constructor(
    private readonly codex: CodexConnection,
    readonly threadId: string,
    private readonly ids: TurnIds,
  ) {}

  async add(input: object[]): Promise<void> {
    const askedAt = Date.now();
    await this.codex.request("thread/queue/add", {
      threadId: this.threadId,
      input,
      clientUserMessageId: this.ids.promptId,
    });
    // Another client can take it before Porta looks there.
    this.seenAt = askedAt;
  }

  /** Whether Porta knows that it was there. */
  get wasQueued(): boolean {
    return this.seenAt > 0;
  }

  async isQueued(): Promise<boolean> {
    return (await this.entry()) !== undefined;
  }

  /**
   * Returns what was in the queue, unless it is not there any more. Another
   * client can have it all the same: see `isTaken`.
   */
  async takeBack(): Promise<object[] | undefined> {
    const entry = await this.entry();
    if (!entry) return undefined;
    const { deleted } = await this.codex.request<{ deleted: boolean }>(
      "thread/queue/delete",
      { threadId: this.threadId, queuedSubmissionId: entry.id },
    );
    return deleted ? entry.input : undefined;
  }

  /** Keep ordinary queue polls small. A final decision must also take older
   * turns into account: the server may have slept between polls. */
  async findTurn({ recentOnly = false } = {}): Promise<Turn | undefined> {
    const { data, nextCursor } = await this.codex.request<Page<Turn>>(
      "thread/turns/list",
      {
        threadId: this.threadId,
        itemsView: "summary",
        limit: RECENT_TURNS,
      },
    );
    const matches = (turn: Turn) => this.hasStarted(turn);
    const found = data.find(matches);
    if (found || !nextCursor || recentOnly) return found;
    return findTurn(this.codex, this.threadId, matches, nextCursor);
  }

  /** The prompt can still be in the queue then, for a moment. */
  hasStarted(turn: Turn): boolean {
    return isTurnOf(this.ids, turn);
  }

  /** Whether another client has begun with it, as far as anybody can see. */
  async isTaken(): Promise<boolean> {
    const { turn } = await newestTurn(this.codex, this.threadId);
    if (await this.isBeginning(turn)) return true;
    // Asked second, because the prompt can show up between the two questions.
    return (await this.findTurn()) !== undefined;
  }

  /**
   * Whether another client has begun a turn that does not show its prompt yet.
   * That can take minutes, when Codex shortens a long session first.
   */
  async isBeginning(newest: Turn | undefined): Promise<boolean> {
    if (!newest || hasEnded(newest) || this.isOther(newest)) return false;
    return this.isOpenElsewhere();
  }

  /**
   * Whether this turn is about something else. Another client clears the queue a
   * moment after it has begun a turn, so an older one is not about the prompt.
   */
  isOther(turn: Turn): boolean {
    const beganAt = (turn.startedAt ?? Infinity) * 1000;
    return hasPrompt(turn) || beganAt < this.seenAt - TOLERANCE_MS;
  }

  /**
   * Whether another process has the session open, as far as Porta can tell
   * without opening it. Codex refuses to restore such a session from the
   * archive, before it even finds that the session is not in there.
   */
  async isOpenElsewhere(): Promise<boolean> {
    // This fails for a session in the archive, and there it has to stay.
    const queue = await this.queue();
    // Without a queue, no other client can have got the prompt.
    if (!queue) return false;
    return this.codex
      .request("thread/unarchive", { threadId: this.threadId })
      .then(
        () => false,
        (err) => {
          // Then this was no answer of Codex.
          if (this.codex.isOver) throw err;
          return toRunError(err).code === "session_busy";
        },
      );
  }

  /**
   * Codex goes on by itself in a session with a goal or with other prompts in
   * its queue, as soon as somebody opens it. That is up to its own clients:
   * Porta would leave in the middle, and does not know the rights for that.
   */
  async isBehindOthers(): Promise<boolean> {
    const hasGoal = await this.codex
      .request<{ goal: { status: string } | null }>("thread/goal/get", {
        threadId: this.threadId,
      })
      .then(
        ({ goal }) => goal?.status === "active",
        () => false, // An older Codex does not know goals.
      );
    const queue = (await this.queue()) ?? [];
    return hasGoal || queue.some((entry) => !this.isOwn(entry));
  }

  private async entry(): Promise<QueuedPrompt | undefined> {
    const askedAt = Date.now();
    const entry = (await this.queue())?.find((entry) => this.isOwn(entry));
    if (entry) this.seenAt = askedAt;
    return entry;
  }

  /** Undefined when Codex is too old to have one. */
  private async queue(): Promise<QueuedPrompt[] | undefined> {
    try {
      const { data } = await this.codex.request<Page<QueuedPrompt>>(
        "thread/queue/list",
        { threadId: this.threadId, limit: 100 },
      );
      return data;
    } catch (err) {
      if (err instanceof TooOldError) return undefined;
      // Codex does not keep a new session that never got a prompt.
      if (toRunError(err).code === "session_not_found") return [];
      throw err;
    }
  }

  private isOwn({ clientUserMessageId }: QueuedPrompt): boolean {
    return clientUserMessageId === this.ids.promptId;
  }
}
