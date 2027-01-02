/**
 * One message to Antigravity: sends it, or looks it up again, and follows the
 * agent until it stops. The agent works in the Language Server, so it goes on
 * when Porta stops.
 */

import type { ApprovalResponse } from "../../contract/index.js";
import { runConversationMutation } from "../../conversation-mutations.js";
import { RPCError } from "../../rpc.js";
import { conversationSignals } from "../../signals.js";
import { withTimeout } from "../../with-timeout.js";
import { keyOfUpdate } from "../live-input.js";
import { RunEmitter } from "../run-emitter.js";
import { providerFailure } from "../provider-failure.js";
import {
  AdapterError,
  stopUnconfirmed,
  toRunError,
  type AdapterRun,
  type RecoverRequest,
  type RunListener,
  type RunInput,
  type RunRequest,
  type RunResult,
  type SteerRequest,
  wholePrompt,
} from "../types.js";
import { answerRequest, requestGone } from "./answers.js";
import {
  RUN_STATUS,
  cancelConversation,
  fetchTrajectory,
  findModel,
  prepareMessage,
  startConversation,
} from "./conversations.js";
import {
  connectionLost,
  explain,
  isUnreachable,
  stillWorking,
} from "./errors.js";
import { readSession, readSteps } from "./sessions.js";
import {
  followSteps,
  type StepStream,
  type StreamTiming,
} from "./step-stream.js";
import { asLastSeen, keepSeen, type NativeStep } from "./steps.js";
import { TurnReport } from "./turn-report.js";
import {
  isoTime,
  outcomeOf,
  positionOf,
  promptOf,
  splitTurns,
  type TurnOutcome,
} from "./turns.js";

export interface RunTiming extends Partial<StreamTiming> {
  /** How long the Language Server may be away, for example while it restarts. */
  lostMs: number;
  /** How long the agent may take to stop. */
  cancelMs: number;
  /** How long to wait before asking it once more to stop. */
  cancelAgainMs: number;
  /** How long to wait for exactly the text that Porta sent. */
  matchMs: number;
}

/** Only the first one ever sends a message. */
export type Task = { send: RunRequest } | { lookUp: RecoverRequest };

/** A run that Porta lost track of is among the last turns, or it is gone. */
const RECENT_TURNS = 20;

/** A text this long is not part of somebody else's message by chance. */
const DISTINCTIVE_CHARS = 40;

export class AntigravityRun implements AdapterRun {
  private readonly emitter: RunEmitter;
  private readonly report: TurnReport;
  private conversationId = "";
  /** Set once the message shows up in the conversation. */
  private turnId: string | undefined;
  /** Resolves then, or when the run is over. */
  private readonly shown: Promise<void>;
  private endWait = () => {};
  /** Where the turn begins at the earliest, and the steps from there on. */
  private start = 0;
  private steps: NativeStep[] = [];
  /** Some of them are others now. After an undo, the turn can be another one. */
  private isInDoubt = false;
  private prompt = "";
  private model?: string;
  private readonly steerKeys: string[] = [];
  private readonly pendingInputs = new Map<number, string>();
  private readonly canSteer: boolean;
  /** From here on, only Antigravity can tell what became of the message. */
  private isSent: boolean;
  /** When Antigravity confirmed that it has the message. */
  private takenAt: number | undefined;
  private isCanceled = false;
  /** When Antigravity was last asked to stop. */
  private interruptedAt: number | undefined;
  /** The agent was at work then. When it only looks idle, it does not listen. */
  private hasHeard = false;
  private isChecking = false;
  private stream: StepStream | undefined;
  private silenceTimer: NodeJS.Timeout | undefined;
  private cancelTimer: NodeJS.Timeout | undefined;

  constructor(
    task: Task,
    listener: RunListener,
    private readonly timing: RunTiming,
  ) {
    this.isSent = "lookUp" in task;
    this.canSteer = "send" in task;
    this.emitter = new RunEmitter(listener);
    this.report = new TurnReport(this.emitter);
    this.shown = new Promise((resolve) => (this.endWait = resolve));
    // Nothing may be reported before the caller has this run.
    Promise.resolve()
      .then(() =>
        "send" in task ? this.send(task.send) : this.lookUp(task.lookUp),
      )
      .catch((err: unknown) => this.fail(err));
  }

  async cancel(): Promise<void> {
    if (this.isCanceled || this.emitter.finished) return;
    this.isCanceled = true;
    if (!this.isSent) return this.finish({ status: "canceled", text: "" });
    this.cancelTimer = setTimeout(() => this.giveUp(), this.timing.cancelMs);
    await this.check(false).catch(() => {});
  }

  /** The native RPC addresses a conversation, so check the actual turn first. */
  async steer(request: SteerRequest): Promise<boolean> {
    const id = this.conversationId;
    const current = () =>
      this.canSteer &&
      !this.emitter.finished &&
      !this.isCanceled &&
      !this.isInDoubt &&
      this.turnId === request.nativeTurnId;
    if (!id || !current()) return false;
    return runConversationMutation(id, async () => {
      if (!current()) return false;
      let send;
      try {
        send = await this.prepare(request, true);
        const { status, numTotalSteps = 0 } = await fetchTrajectory(id);
        if (status !== RUN_STATUS.RUNNING) return false;
        const steps = await readSteps(id, this.start, numTotalSteps);
        const [turn, next] = splitTurns(
          this.start,
          steps,
          undefined,
          this.steerKeys,
        );
        if (
          !current() ||
          next ||
          turn?.id !== this.turnId ||
          this.start + steps.length !== numTotalSteps
        )
          return false;
      } catch {
        return false; // Nothing dispatched.
      }
      // The stream can show the input before the RPC returns. Never retry a
      // lost receipt: the next invocation may already include the correction.
      const index = this.steerKeys.push(keyOfUpdate(request)) - 1;
      this.pendingInputs.set(index, request.promptId);
      try {
        await send();
        return true;
      } catch (err) {
        if (
          !(err instanceof RPCError) ||
          ![
            "invalid_argument",
            "failed_precondition",
            "unimplemented",
            "not_found",
          ].includes(err.code)
        )
          throw err;
        this.steerKeys.pop();
        this.pendingInputs.delete(index);
        return false;
      }
    });
  }

  async respond(approvalId: string, response: ApprovalResponse): Promise<void> {
    try {
      await this.report.answer(approvalId, response, async () => {
        if (!(await this.isStillThere())) throw requestGone();
        await answerRequest(this.conversationId, approvalId, response);
      });
    } catch (err) {
      throw explain(err);
    }
  }

  /** Stops following. The agent goes on, and `recoverRun` can find it again. */
  stop(): void {
    const message = "Porta stopped while Antigravity was working.";
    this.finish({
      status: "interrupted",
      text: this.emitter.draft,
      error: { code: "server_stopped", message },
    });
  }

  // ── The message ──

  private prepare(request: RunInput, live = false) {
    return prepareMessage(this.conversationId, {
      items: [{ type: "text", text: wholePrompt(request) || " " }],
      media: request.images?.map(({ mimeType, data }) => ({
        mimeType,
        inlineData: data,
      })),
      model: this.model,
      fileAccessGranted: false,
      live,
    });
  }

  private async send(request: RunRequest): Promise<void> {
    if (this.emitter.finished) return;
    const { nativeSessionId, cwd: folder } = request;
    const id = nativeSessionId ?? (await startIn(folder));

    // Nobody else may send in between, or the turns would get mixed up.
    await runConversationMutation(id, async () => {
      const history = nativeSessionId
        ? await readSession(id, { limit: 1, toContinue: true })
        : null;
      if (history?.session.activity === "running") throw stillWorking();
      const { numTotalSteps = 0 } = await fetchTrajectory(id);
      const model = await findModel(id, request.model, request.effort).catch(
        (err: unknown) => {
          if (request.model || request.effort) throw err;
          return undefined; // Antigravity can have a default of its own.
        },
      );
      if (this.emitter.finished) return;

      this.conversationId = id;
      const cwd = history?.session.project?.path ?? folder;
      this.emitter.emit({ type: "session", nativeSessionId: id, cwd });
      this.prompt = wholePrompt(request);
      this.model = model;
      const send = await this.prepare(request);
      if (this.emitter.finished) return;

      this.isSent = true;
      this.follow(numTotalSteps);
      try {
        await send();
        this.takenAt = Date.now();
      } catch (err) {
        // When the connection breaks, the message can have arrived all the
        // same. The conversation shows it then.
        if (!isUnreachable(err)) {
          if (!this.isCanceled) throw err;
          return this.finish({ status: "canceled", text: "" });
        }
      }
      // Until then, the conversation still looks free to others.
      await this.shown;
    });
  }

  private async lookUp(request: RecoverRequest): Promise<void> {
    const { nativeSessionId: id, nativeTurnId } = request;
    // Antigravity gives a message no mark by which it could be found.
    if (!id || !nativeTurnId)
      return this.finish({ status: "interrupted", text: "" });
    this.conversationId = id;
    this.steerKeys.push(...(request.steerKeys ?? []));
    const history = await readSession(id, {
      limit: RECENT_TURNS,
      steerKeys: this.steerKeys,
    });
    const turn = history?.turns.find((entry) => entry.id === nativeTurnId);
    const turnId = turn?.id ?? (await findHiddenTurn(id, nativeTurnId));
    if (this.emitter.finished) return;
    if (!turnId) return this.finish({ status: "interrupted", text: "" });

    this.emitter.emit({
      type: "session",
      nativeSessionId: id,
      cwd: history?.session.project?.path,
    });
    this.accept(turnId);
    this.follow(positionOf(turnId));
    if (turn?.status !== "running") await this.check(true);
  }

  private accept(turnId: string): void {
    this.turnId = turnId;
    this.emitter.emit({
      type: "accepted",
      nativeTurnId: turnId,
      ...(this.canSteer ? { canSteer: true } : {}),
    });
    this.endWait();
  }

  // ── The work ──

  private follow(start: number): void {
    this.start = start;
    this.expectNews();
    let hasBegun = false;
    this.stream = followSteps(
      this.conversationId,
      {
        onReady: () => this.stream?.sync(start),
        onSteps: (offset, steps) => this.receive(offset, steps as NativeStep[]),
        onHidden: (offset) =>
          this.receive(
            this.start,
            this.steps.map((step, index) =>
              this.start + index < offset ? asLastSeen(step) : step,
            ),
          ),
        onStatus: (running) => {
          // At rest from the beginning, the agent may only need a moment.
          hasBegun ||= running;
          // When this fails, the silence that follows leads to another check.
          if (hasBegun && !running) this.check(true).catch(() => {});
        },
      },
      {
        label: `run:${this.conversationId.slice(0, 8)}`,
        isWaiting: () => this.report.isWaiting,
        timing: this.timing,
      },
    );
  }

  private confirmInputs(indices: number[] = []): void {
    for (const index of indices) {
      const promptId = this.pendingInputs.get(index);
      if (!promptId) continue;
      this.pendingInputs.delete(index);
      this.emitter.emit({ type: "steer_started", promptId });
    }
  }

  private receive(offset: number, window: NativeStep[]): void {
    this.expectNews();
    const known = Math.max(0, offset - this.start);
    const recent = window.slice(Math.max(0, this.start - offset));
    if (
      this.turnId &&
      recent.some((step, index) => isAnother(step, this.steps[known + index]))
    ) {
      // What somebody else is told now is not for the thread.
      this.isInDoubt = true;
      this.check(false).catch(() => {});
      return;
    }
    this.steps = [...this.steps.slice(0, known), ...recent];
    if (!this.turnId && !this.findMessage()) return; // Still on its way.
    const [turn, next] = splitTurns(
      this.start,
      this.steps,
      this.turnId,
      this.steerKeys,
    );
    if (!turn || turn.id !== this.turnId) {
      this.check(false).catch(() => {});
      return;
    }

    this.confirmInputs(turn.steerIndices);
    const goesOn = this.report.update(turn);
    // Somebody answered in Antigravity, and the agent needs a moment to start.
    if (goesOn) conversationSignals.emit("activate", this.conversationId);
    const { status } = outcomeOf(turn);
    if (
      next ||
      status === "completed" ||
      status === "failed" ||
      this.isCanceled
    ) {
      this.check(false).catch(() => {});
    }
  }

  /**
   * Looks for the message of this run among the new ones, because somebody can
   * write in Antigravity at the same time. Only the text tells them apart. If
   * this took another one for its own, the thread would share what was said in
   * private.
   */
  private findMessage(): boolean {
    const turns = splitTurns(this.start, this.steps);
    const wanted = squeeze(this.prompt);
    const isOverdue =
      this.takenAt !== undefined &&
      Date.now() - this.takenAt > this.timing.matchMs;
    const own =
      turns.find((turn) => squeeze(promptOf(turn)) === wanted) ??
      // Antigravity may have added something to it.
      (isOverdue && wanted.length >= DISTINCTIVE_CHARS
        ? turns.find((turn) => squeeze(promptOf(turn)).includes(wanted))
        : undefined);
    if (!own) return false;
    this.steps = this.steps.slice(own.index - this.start);
    this.start = own.index;
    this.accept(own.id);
    // It can show up long after it was sent. The agent only starts with it now.
    conversationSignals.emit("activate", this.conversationId);
    return true;
  }

  // ── The end ──

  /**
   * Finishes the run when the agent is done, which the steps alone do not tell.
   *
   * @param isIdle The agent had enough time to start. Before that, it can look
   *   as if it had stopped.
   */
  private async check(isIdle: boolean): Promise<void> {
    if (!this.turnId || (this.isChecking && !isIdle)) return;
    this.isChecking = true;
    try {
      const id = this.conversationId;
      const { status = RUN_STATUS.IDLE, numTotalSteps = 0 } =
        await fetchTrajectory(id);
      const [known, later] = splitTurns(
        this.start,
        this.steps,
        this.turnId,
        this.steerKeys,
      );
      const isNewest = known?.id === this.turnId && !later && !this.isInDoubt;
      if (status === RUN_STATUS.RUNNING && isNewest && !this.isCanceled) return;

      // The agent can have written more since the last window. Or somebody has
      // sent another message, whose turn must not be stopped.
      const read = await readSteps(id, this.start, numTotalSteps);
      const { isInDoubt } = this;
      const steps = isInDoubt ? read : keepSeen(read, this.steps);
      const [turn, next] = splitTurns(
        this.start,
        steps,
        isInDoubt ? undefined : this.turnId,
        this.steerKeys,
      );
      if (turn?.id !== this.turnId) {
        const notice = "The message is no longer in the conversation there.";
        return this.finish({
          status: "canceled",
          text: this.emitter.draft,
          notice,
        });
      }
      this.confirmInputs(turn.steerIndices);
      if (isInDoubt) {
        this.isInDoubt = false;
        this.steps = steps;
        this.report.update(turn);
        this.stream?.sync(this.start + steps.length);
      }
      const outcome = outcomeOf(turn, next ? undefined : status);
      const isOver =
        outcome.status !== "running" &&
        (isIdle ||
          next ||
          outcome.status === "completed" ||
          outcome.status === "failed" ||
          // The "no" of a human can look like this too, and the agent goes on.
          (outcome.status === "canceled" && this.hasHeard));
      if (!isOver) {
        // After an answer, the agent may be at work on what comes next.
        if (this.isCanceled && outcomeOf(turn).status !== "completed")
          await this.interrupt(outcome.status === "running");
        return;
      }
      this.report.update(turn, outcome.status === "completed");
      this.finish(this.resultOf(outcome));
    } finally {
      this.isChecking = false;
    }
  }

  /** The agent can miss this while it starts, so it may take more than one. */
  private async interrupt(isAtWork: boolean): Promise<void> {
    const now = Date.now();
    const { interruptedAt = 0 } = this;
    if (now - interruptedAt < this.timing.cancelAgainMs) return;
    this.interruptedAt = now;
    this.hasHeard ||= isAtWork;
    await cancelConversation(this.conversationId);
  }

  private resultOf(outcome: TurnOutcome): RunResult {
    const text = this.emitter.draft;
    // Text that was cut off can look like an answer.
    if (outcome.status === "completed" && this.interruptedAt === undefined) {
      return { status: "completed", text };
    }
    if (this.isCanceled) return { status: "canceled", text };
    switch (outcome.status) {
      case "failed":
        return {
          status: "failed",
          text,
          error: providerFailure(outcome.message),
        };
      case "canceled":
        return {
          status: "canceled",
          text,
          notice: "It was stopped in Antigravity.",
        };
      default:
        return {
          status: "interrupted",
          text,
          error: {
            code: "unfinished",
            message:
              "Antigravity stopped before it was done. Check there what it did before you try again.",
          },
        };
    }
  }

  /** After an undo, another message can be in the place of this one. */
  private async isStillThere(): Promise<boolean> {
    const { conversationId: id, start } = this;
    const message = await readSteps(id, start, start + 1);
    return splitTurns(start, message, this.turnId)[0]?.id === this.turnId;
  }

  /** Every window of steps is a sign of life. */
  private expectNews(): void {
    clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(
      () => void this.onSilence(),
      this.timing.lostMs,
    );
  }

  private async onSilence(): Promise<void> {
    try {
      await withTimeout(this.check(true), this.timing.lostMs);
      if (this.emitter.finished) return;
      if (this.turnId) this.expectNews();
      else this.loseMessage();
    } catch (err) {
      if (this.turnId) this.fail(err);
      else this.loseMessage();
    }
  }

  /** "interrupted" keeps the message from being sent again by itself. */
  private loseMessage(): void {
    if (this.isCanceled) return this.giveUp();
    const message =
      "Porta cannot tell whether Antigravity got the message. Check the conversation there before you try again.";
    this.finish({
      status: "interrupted",
      text: "",
      error: { code: "unfinished", message },
    });
  }

  private fail(err: unknown): void {
    if (this.isCanceled && this.turnId) return this.giveUp();
    const text = this.emitter.draft;
    const error = toRunError(explain(err));
    // Without the Language Server of the agent, another one may still answer.
    // It does not know the conversation.
    const isAway =
      error.code === "agent_unavailable" || error.code === "session_not_found";
    if (this.turnId && isAway) {
      const lost = toRunError(connectionLost());
      return this.finish({ status: "interrupted", text, error: lost });
    }
    this.finish({ status: "failed", text, error });
  }

  /** The agent was told to stop, but it may go on all the same. */
  private giveUp(): void {
    this.finish({
      status: "interrupted",
      text: this.emitter.draft,
      error: stopUnconfirmed("Antigravity"),
    });
  }

  private finish(result: RunResult): void {
    if (this.emitter.finished) return;
    this.stream?.stop();
    clearTimeout(this.silenceTimer);
    clearTimeout(this.cancelTimer);
    if (result.status !== "completed") {
      this.report.breakOff(
        result.status === "canceled" ? "canceled" : "interrupted",
      );
    }
    this.emitter.finish(result);
    this.endWait();
  }
}

const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();

/** Whether two steps in the same place were not written at the same time. */
function isAnother(step: NativeStep, before: NativeStep | undefined): boolean {
  const now = isoTime(step.metadata?.createdAt);
  const then = isoTime(before?.metadata?.createdAt);
  return now !== undefined && then !== undefined && now !== then;
}

/** Finds a turn although a step that cannot be sent hides its message. */
async function findHiddenTurn(
  conversationId: string,
  turnId: string,
): Promise<string | undefined> {
  const position = positionOf(turnId);
  const [message] = await readSteps(conversationId, position, position + 1);
  return message?._corrupted ? turnId : undefined;
}

/** Antigravity asks for files as it is set up, just as in its own chat. */
async function startIn(folder: string | undefined): Promise<string> {
  const begin = () => startConversation({ folder, fileAccessGranted: false });
  // After a restart, Antigravity has another address. The first failure makes
  // Porta look for it. An empty conversation too many would do no harm.
  const { cascadeId } = await begin().catch((err: unknown) => {
    if (isUnreachable(err)) return begin();
    throw err;
  });
  if (cascadeId) return cascadeId;
  throw new AdapterError(
    "agent_error",
    "Antigravity did not start a conversation. Try again.",
  );
}
