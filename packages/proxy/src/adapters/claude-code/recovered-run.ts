import { isDeepStrictEqual } from "node:util";
import type { ActivityItem, ItemStatus } from "../../contract/index.js";
import { hasAliveSignal } from "../../platform/shared.js";
import { commandLineOf } from "../agent-process.js";
import { RunEmitter } from "../run-emitter.js";
import {
  stopUnconfirmed,
  type AdapterRun,
  type RecoverRequest,
  type RunListener,
} from "../types.js";
import { readOpenSessions } from "./open-sessions.js";
import { readSteps } from "./steps.js";
import { endOfWork } from "./tool-items.js";
import type { Transcripts } from "./transcripts.js";
import { readTurns, type Turn } from "./turns.js";

const STOPPING_POLL_MS = 100;

export interface RecoveryTiming {
  /** How often a run that is still going is looked at. */
  pollMs: number;
  /** How long an interrupted run may take to end. */
  haltMs: number;
}

interface FoundTurn extends Turn {
  steps: Map<string, ActivityItem>;
}

/** The process that works on the session although its Porta is gone. */
interface Worker {
  pid: number;
  /** Undefined when the system does not tell who started it. */
  isOurs: boolean | undefined;
  isIdle: boolean;
  /** When it was last in the list of open sessions. */
  listedAt: number;
}

/**
 * Finds out how a run went that Porta lost track of.
 *
 * Claude Code finishes its turn, and its work in the background, even when
 * Porta was killed. The run therefore goes on as long as its process does.
 */
export class RecoveredRun implements AdapterRun {
  /** Resolves after "finished" was reported. */
  readonly ended: Promise<void>;
  /** Empty when Porta never got to know it. */
  readonly sessionId: string;
  private readonly promptId: string;
  private readonly turnId: string;
  private readonly emitter: RunEmitter;
  /** Steps as they were last reported, by ID. */
  private readonly shown = new Map<string, ActivityItem>();
  private canceledAt: number | undefined;
  private isClosed = false;
  private wake = () => {};

  constructor(
    request: RecoverRequest,
    listener: RunListener,
    private readonly configDir: string,
    private readonly transcripts: Transcripts,
    private readonly timing: RecoveryTiming,
  ) {
    this.sessionId = request.nativeSessionId ?? "";
    this.promptId = request.promptId;
    this.turnId = request.nativeTurnId ?? request.promptId;
    this.emitter = new RunEmitter(listener);
    this.ended = this.follow().catch((err: unknown) => this.emitter.fail(err));
  }

  async cancel(): Promise<void> {
    this.canceledAt ??= Date.now();
    this.wake();
    await this.ended;
  }

  /** Stops watching. The next start of Porta finds the run again. */
  async close(): Promise<void> {
    this.isClosed = true;
    this.wake();
    await this.ended;
  }

  async respond(): Promise<void> {
    throw new Error("This request is no longer open.");
  }

  private async follow(): Promise<void> {
    if (!this.sessionId) return this.finish(undefined);
    let worker: Worker | undefined;
    for (;;) {
      const wasIdle = worker?.isIdle;
      // Asked first, because a process that is gone has written everything.
      worker = await this.findWorker(worker);
      const found = await this.findTurn();
      if (found) {
        this.emitter.emit({ type: "session", nativeSessionId: this.sessionId });
        this.emitter.emit({ type: "accepted", nativeTurnId: this.turnId });
        for (const [id, item] of found.steps) this.show(id, item);
        this.emitter.setDraft(found.answer);
      }
      if (
        !worker ||
        // A newer turn means that this one is over, unless it has no end. Then
        // the human opened the session in the middle of it, and went on there.
        (found?.isLast === false && found.status !== "interrupted") ||
        // Looks twice, because the last entries are written with a delay.
        (worker.isIdle && wasIdle)
      ) {
        return this.finish(found);
      }
      if (this.isClosed) return this.finish(found, true);

      const isCanceled = this.canceledAt !== undefined;
      if (isCanceled && !worker.isIdle) {
        const isOverdue = Date.now() - this.canceledAt! > this.timing.haltMs;
        // The other processes are not Porta's to stop.
        if (worker.isOurs) {
          stop(worker.pid, isOverdue);
          this.endSteps("canceled");
        } else if (isOverdue) {
          return this.finish(found, true);
        }
      }
      await this.pause(isCanceled ? STOPPING_POLL_MS : this.timing.pollMs);
    }
  }

  private show(id: string, item: ActivityItem): void {
    const known = this.shown.get(id);
    // A tool that Porta stopped says that it failed.
    const wasStopped = known?.status === "canceled" && item.status !== "done";
    if (wasStopped || isDeepStrictEqual(known, item)) return;
    this.shown.set(id, item);
    this.emitter.emit({ type: "activity", id, item });
  }

  /** For the steps that are still going on. */
  private endSteps(status?: ItemStatus): void {
    for (const [id, item] of this.shown) this.show(id, endOfWork(item, status));
  }

  private finish(turn: Turn | undefined, goesOn = false): void {
    // Only work in the background can do without a result, and nobody knows how
    // that ended if the session does not tell.
    this.endSteps(turn?.status === "completed" ? undefined : "interrupted");
    if (turn?.status === "failed")
      return this.emitter.fail(new Error(turn.error));
    const text = turn?.answer ?? "";
    if (turn?.status === "completed") {
      this.emitter.finish({ status: "completed", text });
    } else if (this.canceledAt === undefined) {
      this.emitter.finish({ status: "interrupted", text });
    } else if (goesOn) {
      const error = stopUnconfirmed("Claude Code");
      this.emitter.finish({ status: "interrupted", text, error });
    } else {
      this.emitter.finish({ status: "canceled", text });
    }
  }

  private async findWorker(
    known: Worker | undefined,
  ): Promise<Worker | undefined> {
    const open = (await readOpenSessions(this.configDir)).filter(
      ({ sessionId, isHeadless }) => sessionId === this.sessionId && isHeadless,
    );
    const workers = await Promise.all(
      open.map(async ({ pid, activity }): Promise<Worker> => ({
        pid,
        isOurs: known?.pid === pid ? known.isOurs : await this.isOurs(pid),
        isIdle: activity === "idle",
        listedAt: Date.now(),
      })),
    );
    const worker =
      workers.find(({ isOurs }) => isOurs) ??
      workers.find(({ isOurs }) => isOurs === undefined);
    if (worker) return worker;
    // It takes itself off the list a moment before it ends.
    const isEnding =
      known &&
      hasAliveSignal(known.pid) &&
      Date.now() - known.listedAt < this.timing.haltMs;
    return isEnding ? { ...known, isIdle: false } : undefined;
  }

  /**
   * A script of the user can work on the same session. And the ID of a process
   * that was killed goes to another program some day.
   */
  private async isOurs(pid: number): Promise<boolean | undefined> {
    const commandLine = await commandLineOf(pid);
    // It can show a title in place of its arguments.
    if (!commandLine || commandLine === "claude") return undefined;
    return commandLine.includes(this.promptId);
  }

  private async findTurn(): Promise<FoundTurn | undefined> {
    const transcript = await this.transcripts.find(this.sessionId);
    if (!transcript) return undefined;
    const { path } = transcript;
    const find = (turns: Turn[]) => turns.find(({ id }) => id === this.turnId);
    const turn = find(await readTurns(path, (turns) => !!find(turns)));
    return turn && { ...turn, steps: await readSteps(path, turn.id) };
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

function stop(pid: number, isOverdue: boolean): void {
  try {
    process.kill(pid, isOverdue ? "SIGKILL" : "SIGTERM");
  } catch {
    // It ended in the meantime.
  }
}
