/**
 * One turn of a Codex session: sends the prompt or looks it up again, follows
 * the turn, and lets go of the session when it is over.
 *
 * When another client has the session open, that one gets the prompt.
 */

import { setTimeout as delay } from "node:timers/promises";
import type {
  AccessLevel,
  ApprovalResponse,
  RunError,
} from "../../contract/index.js";
import { MCP_SERVER, ToolServer } from "../mcp.js";
import { RunEmitter } from "../run-emitter.js";
import { providerFailure } from "../provider-failure.js";
import { amountOf } from "../step-words.js";
import {
  AdapterError,
  stopUnconfirmed,
  toRunError,
  type AdapterRun,
  type RecoverRequest,
  type RunInput,
  type RunListener,
  type RunRequest,
  type RunResult,
  type RunTools,
  type SteerRequest,
  wholePrompt,
} from "../types.js";
import { requireFolder } from "../folder.js";
import {
  toApproval,
  toPassOn,
  type PassOnAnswer,
  type PendingApproval,
} from "./approvals.js";
import type { CodexConnection, ConnectionEvents } from "./connection.js";
import { hasPrompt, isTurnOf, type UserMessage } from "./messages.js";
import { openSession, RELEASE_AT_ONCE } from "./open-session.js";
import type {
  FileChange,
  Notification,
  OpenedThread,
  Page,
  RequestId,
  SandboxPolicy,
  ServerRequest,
  Thread,
  ThreadItem,
  Turn,
} from "./protocol.js";
import { PassedPrompt } from "./queue.js";
import { findTurn, hasEnded, itemsOf, newestTurn } from "./sessions.js";
import { TurnReport } from "./turn-report.js";

/** The ways to reach Codex. */
export interface CodexServers {
  /** The shared server when one is running, else a process for this run alone. */
  open(events: ConnectionEvents, withTools?: boolean): Promise<CodexConnection>;
  /** Undefined when no shared server is running. */
  joinShared(events: ConnectionEvents): Promise<CodexConnection | undefined>;
  lookUp<T>(question: (codex: CodexConnection) => Promise<T>): Promise<T>;
}

/** Only the first one ever sends a prompt. */
export type Task =
  { send: RunRequest; tools?: RunTools } | { lookUp: RecoverRequest };

interface OpenApproval {
  approval: PendingApproval;
  answer: (result: unknown) => void;
  /** The item that waits for the answer. */
  itemId?: string;
}

export class CodexRun implements AdapterRun {
  private readonly emitter: RunEmitter;
  private readonly report: TurnReport;
  private readonly events: ConnectionEvents = {
    onMessage: (message) => this.next(() => this.receive(message)),
    onClose: (reason) => this.next(() => this.breakOff(reason)),
  };
  private steps: Promise<void> = Promise.resolve();
  private connection: CodexConnection | undefined;
  /** Unlike the other settings, this one still decides who sees an MCP request. */
  private previousReviewer?: string;
  private closing?: Promise<void>;
  private toolServer: ToolServer | undefined;
  private threadId = "";
  private quotaReset?: number;
  /** Not certain to be the run's own turn until the prompt is accepted. */
  private turnId = "";
  private readonly pendingInputs = new Set<string>();
  /** Codex can have the prompt, and goes on with it when Porta leaves. */
  private goesOnAlone = false;
  /** The sessions of this run: its own and those of its subagents. */
  private readonly threads = new Set<string>();
  /** Sessions on the shared server that have nothing to do with this run. */
  private readonly otherThreads = new Set<string>();
  private readonly approvals = new Map<string, OpenApproval>();
  /** By item ID, because a request to change files does not name them. */
  private readonly changes = new Map<string, FileChange[]>();
  /** Set until Codex has repeated the requests that are still open. */
  private catchingUp: boolean;
  private stopReason: "canceled" | "server_stopped" | undefined;
  /** Ends what the run waits for by itself. */
  private wake = () => {};
  private graceTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly task: Task,
    listener: RunListener,
    private readonly servers: CodexServers,
    private readonly timing: {
      graceMs: number;
      answerMs: number;
      lookMs: number;
      quietMs: number;
    },
    /** Sessions whose other client may get prompts that are not the human's. */
    private readonly mayPassOn: Set<string>,
  ) {
    this.emitter = new RunEmitter(listener);
    this.report = new TurnReport(this.emitter, "lookUp" in task);
    this.catchingUp = "lookUp" in task;
    this.next(() =>
      "send" in task ? this.send(task.send) : this.lookUp(task.lookUp),
    );
  }

  async steer(request: SteerRequest): Promise<boolean> {
    const codex = this.connection;
    const { nativeTurnId, promptId } = request;
    if (
      !codex ||
      !this.emitter.promptAccepted ||
      this.stopReason ||
      this.emitter.finished ||
      !this.turnId ||
      this.turnId !== nativeTurnId ||
      !("send" in this.task)
    )
      return false;
    // item/started can arrive before the turn/steer response.
    this.pendingInputs.add(promptId);
    try {
      const { turnId } = await codex.request<{ turnId: string }>("turn/steer", {
        threadId: this.threadId,
        expectedTurnId: nativeTurnId,
        clientUserMessageId: promptId,
        input: inputOf(request),
      });
      if (turnId === nativeTurnId) return true;
    } catch (err) {
      // Only a negative RPC response is a definite refusal.
      if (err instanceof AdapterError && !codex.isOver) {
        this.pendingInputs.delete(promptId);
        return false;
      }
      throw err;
    }
    throw new Error("Codex acknowledged a different turn.");
  }

  async cancel(): Promise<void> {
    if (this.stopReason || this.emitter.finished) return;
    this.stopReason = "canceled";
    this.wake();
    this.closeAfterGrace();
    // Without a turn, `send` notices at its next step.
    if (this.turnId) void this.interrupt();
    this.takeToolsBack();
  }

  async respond(approvalId: string, response: ApprovalResponse): Promise<void> {
    const open = this.approvals.get(approvalId);
    if (!open) {
      throw new AdapterError(
        "agent_error",
        this.catchingUp
          ? "Porta is still joining this turn again. Try once more in a moment."
          : "This request is no longer open.",
      );
    }
    const result = open.approval.resultFor(response);
    this.closeApproval(approvalId);
    open.answer(result);
  }

  /** Porta stops. A turn that another client can see goes on without it. */
  async stop(): Promise<void> {
    this.stopReason ??= "server_stopped";
    this.takeToolsBack();
    const closing = this.release();
    this.wake();
    await closing;
    await this.steps;
  }

  /**
   * One step at a time, so what Codex sends early waits until the run knows
   * its turn.
   */
  private next(step: () => Promise<void> | void): void {
    this.steps = this.steps.then(async () => {
      if (this.emitter.finished) return;
      try {
        await step();
      } catch (err) {
        await this.breakOff(err);
      }
    });
  }

  // ── A new prompt ──

  private async send(request: RunRequest): Promise<void> {
    const { nativeSessionId, promptId } = request;
    const cwd = nativeSessionId ? undefined : await requireFolder(request.cwd);
    const codex = await this.servers.open(this.events, !!this.tools);
    this.connection = codex;
    this.checkWanted();
    if (!nativeSessionId)
      return this.begin(request, await this.openWithTools({ cwd }));
    const prompt = new PassedPrompt(codex, nativeSessionId, { promptId });
    const opened = await this.openIfFree(prompt);
    this.checkWanted();
    return opened ? this.begin(request, opened) : this.passOn(request, prompt);
  }

  private async begin(
    request: RunRequest,
    opened: OpenedThread,
  ): Promise<void> {
    this.checkWanted();
    const codex = this.connection!;
    const { nativeSessionId, promptId, access, model, effort } = request;
    if (opened.thread.status.type === "active") {
      throw new AdapterError(
        "session_busy",
        "Codex is still working in this session.",
      );
    }
    this.threadId = opened.thread.id;
    this.threads.add(this.threadId);
    this.emitter.emit({
      type: "session",
      nativeSessionId: this.threadId,
      cwd: opened.cwd,
      // Codex only keeps a new session once it has a prompt.
      ...(nativeSessionId ? {} : { provisional: true }),
    });
    this.checkWanted();
    this.goesOnAlone = codex.shared;
    const rules = rulesFor(access, opened);
    const { turn } = await codex
      .request<{ turn: Turn }>("turn/start", {
        threadId: this.threadId,
        clientUserMessageId: promptId,
        input: inputOf(request),
        ...rules,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      })
      .catch(this.refused);
    // Put the sandbox, policy, model and effort back for the next client.
    // Codex 0.177 reads the session reviewer again at each MCP call, even the
    // first one. Restoring that here can also turn a manual review into Auto.
    if (rules.approvalsReviewer !== opened.approvalsReviewer)
      this.previousReviewer = opened.approvalsReviewer;
    codex
      .request("thread/settings/update", settingsOf(opened, request))
      .catch(() => {});
    this.turnId = turn.id;
    if (this.stopReason === "canceled") void this.interrupt();
  }

  private checkWanted(): void {
    if (this.stopReason)
      throw new AdapterError("server_stopped", "Porta was stopped.");
  }

  private get tools(): RunTools | undefined {
    return "send" in this.task ? this.task.tools : undefined;
  }

  private async openWithTools(
    session: Pick<RunRequest, "nativeSessionId" | "cwd">,
  ): Promise<OpenedThread> {
    if (this.tools) {
      // A subagent has a session of its own.
      const isOwnCall = (meta: unknown) =>
        (meta as { threadId?: unknown } | null)?.threadId === this.threadId;
      this.toolServer = await ToolServer.start(this.tools, isOwnCall).catch(
        () => undefined,
      );
      this.checkWanted();
    }
    try {
      return await openSession(this.connection!, session, this.toolServer);
    } catch (err) {
      // A policy may reject the extra server. Retry only the config, before
      // any turn was submitted. Never replay a prompt or a lost connection.
      const { code, message } = toRunError(err);
      if (
        !this.toolServer ||
        code !== "agent_error" ||
        !(message.includes(MCP_SERVER) || /mcp_servers\b/i.test(message))
      )
        throw err;
      this.takeToolsBack();
      this.checkWanted();
      return openSession(this.connection!, session);
    }
  }

  private takeToolsBack(): void {
    this.toolServer?.close();
    this.toolServer = undefined;
  }

  /** Codex has the prompt all the same when only the connection has ended. */
  private readonly refused = (err: unknown): never => {
    this.goesOnAlone &&= this.connection!.isOver;
    throw err;
  };

  /**
   * The first message of a turn tells which client started it. When two clients
   * start one at the same moment, Codex adds the second message to the turn of
   * the first client, and answers with that turn.
   */
  private async identify(message: UserMessage): Promise<void> {
    if (this.emitter.promptAccepted) {
      const promptId = message.clientId;
      if (promptId && this.pendingInputs.delete(promptId))
        this.emitter.emit({ type: "steer_started", promptId });
      return;
    }
    if (isPromptOf(this.task, message)) return this.accept();
    this.turnId = "";
    if ("lookUp" in this.task) return this.findOut(this.task.lookUp);
    await this.end({
      status: "interrupted",
      text: "",
      error: {
        code: "unfinished",
        message:
          "Another Codex client started a turn in this session at the same moment, and Codex added this message to that turn. It has the access rights of the other client. Check in Codex what it did before you ask again.",
      },
    });
  }

  private accept(): void {
    this.emitter.emit({
      type: "accepted",
      nativeTurnId: this.turnId,
      ...("send" in this.task ? { canSteer: true } : {}),
    });
    if (this.stopReason === "canceled") void this.interrupt();
  }

  private async interrupt(): Promise<void> {
    const { threadId, turnId } = this;
    const codex = this.connection!;
    // This could be a turn of another client. `accept` tries again.
    if (codex.shared && !this.emitter.promptAccepted) return;
    while (!this.emitter.finished) {
      try {
        await codex.request("turn/interrupt", { threadId, turnId });
        return;
      } catch {
        // Codex refuses this until a turn that it has accepted really begins.
        await delay(50);
      }
    }
  }

  // ── A session that another client has open ──

  /** Undefined when only another client can go on with the session. */
  private async openIfFree(
    prompt: PassedPrompt,
  ): Promise<OpenedThread | undefined> {
    if (await prompt.isBehindOthers()) return undefined;
    const { threadId: nativeSessionId } = prompt;
    try {
      return await this.openWithTools({ nativeSessionId });
    } catch (err) {
      if (toRunError(err).code !== "session_busy") throw err;
      this.takeToolsBack();
      return undefined;
    }
  }

  private async passOn(
    request: RunRequest,
    prompt: PassedPrompt,
  ): Promise<void> {
    const { threadId } = prompt;
    if (request.optional) {
      const { turn } = await newestTurn(this.connection!, threadId);
      const isBusy = turn !== undefined && !hasEnded(turn);
      const isBehind = await prompt.isBehindOthers();
      const reason = whyWaiting(turn, { isBusy, isBehind });
      if (reason) throw new AdapterError("session_busy", reason);
    }
    // The human can do the same in that client. But no other agent may get
    // around the access level of the thread like this.
    if (request.unasked && !this.mayPassOn.has(threadId)) {
      const answer = await this.askToPassOn();
      this.checkWanted();
      if (answer === "session") this.mayPassOn.add(threadId);
      if (answer === "no") {
        const notice = "You did not let Codex answer in its other window.";
        return this.end({ status: "canceled", text: "", notice });
      }
    }
    this.emitter.emit({ type: "session", nativeSessionId: threadId });
    await this.handOver(prompt, inputOf(request));
    await this.follow(prompt);
  }

  private async handOver(prompt: PassedPrompt, input: object[]): Promise<void> {
    this.goesOnAlone = true;
    await prompt.add(input).catch(this.refused);
  }

  private askToPassOn(): Promise<PassOnAnswer | undefined> {
    return new Promise((resolve) => {
      this.wake = () => resolve(undefined);
      this.show("pass_on", {
        approval: toPassOn(),
        answer: (answer) => resolve(answer as PassOnAnswer),
      });
    });
  }

  /** Follows the prompt until the other client is done with it. */
  private async follow(prompt: PassedPrompt): Promise<void> {
    const turn = await this.untilTaken(prompt);
    if (turn) await this.readAlong(prompt, turn);
  }

  /** Undefined when the run is over by then, or goes on here. */
  private async untilTaken(prompt: PassedPrompt): Promise<Turn | undefined> {
    const isOptional = "send" in this.task && this.task.send.optional;
    let checkAt = 0;
    let before = "";
    while (!this.emitter.finished) {
      const lookedAt = performance.now();
      const isQueued = await prompt.isQueued();
      // Asked second, because it is there soon after it has left the queue.
      const turn = isQueued
        ? undefined
        : await prompt.findTurn({ recentOnly: true });
      if (turn) return turn;
      if (this.stopReason === "canceled") {
        if (!isQueued) await this.end(this.stoppedElsewhere());
        else if (await this.takeBack(prompt))
          await this.end({ status: "canceled", text: "" });
        continue;
      }
      if (lookedAt >= checkAt) {
        checkAt = lookedAt + this.timing.quietMs;
        const { turn: newest, isRunning } = await newestTurn(
          this.connection!,
          prompt.threadId,
        );
        if (newest && prompt.hasStarted(newest)) return newest;
        const now = JSON.stringify([isQueued, newest]);
        const isStuck =
          now === before && !isRunning && !(await prompt.isBeginning(newest));
        before = now;
        if (isStuck && !isQueued) {
          const completed = await prompt.findTurn();
          if (completed) return completed;
          await this.end(prompt.wasQueued ? takenOut : notReceived);
          continue;
        }
        const isBehind = await prompt.isBehindOthers();
        const isLeft =
          isStuck && !isBehind && !(await prompt.isOpenElsewhere());
        if (isLeft && (await this.takeOver(prompt))) return undefined;
        const isBusy =
          newest !== undefined && !hasEnded(newest) && prompt.isOther(newest);
        const reason = whyWaiting(newest, { isBusy, isBehind, isStuck });
        if (reason && isOptional) {
          if (await this.takeBack(prompt))
            throw new AdapterError("session_busy", reason);
          continue;
        }
        this.emitter.emit({ type: "hint", text: reason ?? ANSWERED_ELSEWHERE });
      }
      await this.pauseSince(lookedAt);
    }
    return undefined;
  }

  /** Undefined when another client has the prompt already. */
  private async takeBack(prompt: PassedPrompt): Promise<object[] | undefined> {
    const input = await prompt.takeBack();
    if (!input) return undefined;
    // That client begins a turn first, and clears the queue a moment later.
    await delay(this.timing.lookMs);
    return (await prompt.isTaken()) ? undefined : input;
  }

  /** Goes on here after all, if no client has the session open any more. */
  private async takeOver(prompt: PassedPrompt): Promise<boolean> {
    // Otherwise Codex would start with it by itself, as soon as it is open.
    const input = await this.takeBack(prompt);
    if (!input) return false;
    this.goesOnAlone = false;
    const opened = await this.openIfFree(prompt);
    if (!opened) {
      await this.handOver(prompt, input);
      return false;
    }
    if ("send" in this.task) {
      this.emitter.emit({ type: "hint", text: "" });
      await this.begin(this.task.send, opened);
    } else {
      await this.end(notReceived);
    }
    return true;
  }

  private async readAlong(prompt: PassedPrompt, found: Turn): Promise<void> {
    const { threadId } = prompt;
    const isSent = "send" in this.task;
    const known = new Set<string>();
    // After a restart, it is open whether anybody works on it.
    let quietSince = isSent ? performance.now() : -Infinity;
    this.emitter.emit({ type: "session", nativeSessionId: threadId });
    this.emitter.emit({ type: "accepted", nativeTurnId: found.id });
    for (let turn = found; ; turn = (await prompt.findTurn()) ?? turn) {
      const lookedAt = performance.now();
      const isQuiet = lookedAt - quietSince >= this.timing.quietMs;
      if (isQuiet) quietSince = lookedAt;
      for (const item of await itemsOf(this.connection!, threadId, turn)) {
        const state = `${item.id} ${isDone(item)}`;
        if (known.has(state)) continue;
        known.add(state);
        quietSince = lookedAt;
        this.report.update(item, isDone(item));
      }
      if (hasEnded(turn)) return this.complete(turn);
      if (isQuiet && (await this.isAbandoned(prompt, turn))) {
        const error = isSent ? closedElsewhere : undefined;
        return this.end({ ...this.resultOf(turn), error });
      }
      if (this.stopReason === "canceled")
        return this.end(this.stoppedElsewhere());
      this.emitter.emit({ type: "hint", text: ANSWERED_ELSEWHERE });
      await this.pauseSince(lookedAt);
    }
  }

  /** When the process of a turn is killed, nobody ends that turn. */
  private async isAbandoned(
    prompt: PassedPrompt,
    { id }: Turn,
  ): Promise<boolean> {
    const { thread, turn } = await newestTurn(
      this.connection!,
      prompt.threadId,
    );
    if (turn?.id !== id) {
      // It can have ended since Porta looked, and the next one has begun.
      const own = await prompt.findTurn();
      return !own || !hasEnded(own);
    }
    if (hasEnded(turn) || thread.status.type === "active") return false;
    return !(await prompt.isOpenElsewhere());
  }

  private stoppedElsewhere(): RunResult {
    const text = this.report.answer(false);
    return { status: "interrupted", text, error: stopElsewhere };
  }

  /** Codex has to read all of a long session each time, and that takes a while. */
  private async pauseSince(lookedAt: number): Promise<void> {
    if (this.stopReason === "canceled") return; // Since that look.
    const { lookMs } = this.timing;
    const ms = Math.max(lookMs, (performance.now() - lookedAt) * 5);
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  // ── A prompt from before a restart ──

  private async lookUp(request: RecoverRequest): Promise<void> {
    const { nativeSessionId } = request;
    if (!nativeSessionId) return this.end({ status: "interrupted", text: "" });
    this.threadId = nativeSessionId;
    this.threads.add(this.threadId);
    this.connection = await this.servers.joinShared(this.events);
    this.goesOnAlone = this.connection !== undefined;
    // Only a person stops the turn itself.
    if (this.stopReason === "server_stopped") this.checkWanted();
    if (this.connection && (await this.rejoin(this.connection, request)))
      return;
    await this.findOut(request);
  }

  /** Reads how the turn ended, or follows it while another client has it. */
  private async findOut(request: RecoverRequest): Promise<void> {
    const isOver = this.connection
      ? await this.readBack(this.connection, request)
      : await this.servers.lookUp((codex) => this.readBack(codex, request));
    if (isOver) return;
    this.connection ??= await this.servers.open(this.events);
    if (this.stopReason === "server_stopped") this.checkWanted();
    this.goesOnAlone = true;
    await this.follow(
      new PassedPrompt(this.connection, this.threadId, request),
    );
  }

  /** The shared server goes on with a turn while Porta is away. */
  private async rejoin(
    codex: CodexConnection,
    request: RecoverRequest,
  ): Promise<boolean> {
    const { threadId } = this;
    const isActive = await codex
      .request<{ thread: Thread }>("thread/read", { threadId })
      .then(
        ({ thread }) => thread.status.type === "active",
        () => false, // `readBack` finds out what is wrong with the session.
      );
    if (!isActive) return false;
    const turn = await this.joinSession(codex, threadId);
    if (turn?.status !== "inProgress") return false;
    const isOurs = isTurnOf(request, turn);
    // One without a message can be about something else as well, such as a goal.
    const isOther = async () =>
      hasPrompt(turn) ||
      (await new PassedPrompt(codex, threadId, request).isQueued());
    if (!isOurs && (await isOther())) return false;

    this.emitter.emit({ type: "session", nativeSessionId: threadId });
    this.turnId = turn.id;
    if (isOurs) this.accept();
    for (const item of turn.items) this.report.update(item, isDone(item));
    // Codex repeats the open requests of a session to whoever joins it.
    const { data } = await codex.request<Page<Thread>>("thread/list", {
      ancestorThreadId: threadId,
      limit: 100,
    });
    const { subagents } = this.report;
    for (const { id, status } of data) {
      const isActive = status.type === "active";
      // The others can have ended while Porta was away.
      if (!isActive && !subagents.isOpen(id)) continue;
      if (!(await this.isOurs(id))) continue;
      const newest = isActive
        ? await this.joinSession(codex, id)
        : await newestTurn(codex, id).then(
            ({ turn }) => turn,
            () => undefined, // Then it stays unknown how that one ended.
          );
      if (newest) subagents.follow(id, newest);
    }
    // What Codex sent in the meantime comes first.
    this.next(() => {
      this.catchingUp = false;
    });
    return true;
  }

  /** Returns the newest turn. */
  private async joinSession(
    codex: CodexConnection,
    threadId: string,
  ): Promise<Turn | undefined> {
    const { initialTurnsPage } = await codex.request<OpenedThread>(
      "thread/resume",
      {
        threadId,
        ...RELEASE_AT_ONCE,
        excludeTurns: true,
        initialTurnsPage: { limit: 1, itemsView: "full" },
      },
    );
    const turn = initialTurnsPage?.data[0];
    turn?.items.forEach((item) => this.noteFiles(item));
    return turn;
  }

  /** Returns false when another client can have the prompt. */
  private async readBack(
    codex: CodexConnection,
    request: RecoverRequest,
  ): Promise<boolean> {
    const { threadId } = this;
    const wasThere = request.nativeTurnId !== undefined;
    const prompt = new PassedPrompt(codex, threadId, request);
    // Asked first, because the turn is there soon after it has left the queue.
    const isQueued = prompt.isQueued();
    // This fails for a session in the archive, which can have the turn.
    await isQueued.catch(() => {});
    const turn = await findTurn(codex, threadId, (entry) =>
      isTurnOf(request, entry),
    ).catch((err) => {
      // Codex does not keep a new session that never got a prompt.
      if (wasThere || toRunError(err).code !== "session_not_found") throw err;
      return null;
    });
    if (!turn) {
      const isUnclear = turn === undefined && !wasThere;
      if ((await isQueued) || (isUnclear && (await prompt.isTaken())))
        return false;
      // The user can take back a turn that Codex had.
      await this.end(
        wasThere ? { ...notReceived, error: undefined } : notReceived,
      );
      return true;
    }
    if (!hasEnded(turn)) {
      const { turn: newest } = await newestTurn(codex, threadId);
      if (newest?.id === turn.id) return false;
    }
    this.emitter.emit({ type: "session", nativeSessionId: threadId });
    this.emitter.emit({ type: "accepted", nativeTurnId: turn.id });
    for (const item of await itemsOf(codex, threadId, turn))
      this.report.update(item, true);
    // The parent can finish without waiting. Replaying its spawn alone
    // then shows a running child long after the child's report was saved.
    // Only read work started during this parent turn, never a later one.
    const { subagents } = this.report;
    for (const [id] of subagents.ownedTurns) {
      // Timestamps have one-second precision. Match from the spawn forward
      // to avoid reading a later client's answer, or an earlier wait twice.
      const expected = subagents.recoveryIndex(id);
      if (expected === undefined) continue;
      let index = 0;
      const child = await findTurn(
        codex,
        id,
        (entry) => {
          if (
            entry.rootTurnId &&
            entry.rootTurnId !== (turn.rootTurnId ?? turn.id)
          )
            return false;
          if (
            entry.startedAt === null ||
            (turn.startedAt !== null && entry.startedAt < turn.startedAt) ||
            (turn.completedAt !== null && entry.startedAt > turn.completedAt)
          )
            return false;
          return index++ === expected;
        },
        null,
        "asc",
      ).catch(() => undefined);
      if (child && hasEnded(child)) subagents.follow(id, child);
    }
    await this.end(this.resultOf(turn));
    return true;
  }

  // ── What Codex sends ──

  private async receive(message: Notification | ServerRequest): Promise<void> {
    if ("id" in message) return this.ask(message);
    switch (message.method) {
      case "account/rateLimits/updated": {
        const limits = message.params.rateLimits;
        // A usage sample alone never triggers a transfer.
        this.quotaReset = Math.max(
          0,
          ...[limits?.primary, limits?.secondary].map(
            (w) => (w && w.usedPercent >= 100 && w.resetsAt) || 0,
          ),
        );
        return;
      }
      case "item/started":
      case "item/completed": {
        const { item } = message.params;
        this.noteFiles(item);
        if (!this.isOurTurn(message.params)) return;
        if (item.type === "userMessage") return this.identify(item);
        this.report.update(item, message.method === "item/completed");
        return;
      }
      case "item/agentMessage/delta": {
        const { params } = message;
        if (this.isOurTurn(params))
          this.report.write(params.itemId, params.delta);
        return;
      }
      case "thread/tokenUsage/updated": {
        const { params } = message;
        const { threadId, tokenUsage } = params;
        const counts =
          threadId === this.threadId
            ? this.isOurTurn(params)
            : await this.isOurs(threadId);
        if (counts)
          this.report.use(threadId, tokenUsage.total, tokenUsage.last);
        return;
      }
      case "serverRequest/resolved": {
        const approvalId = this.approvalIdOf(message.params.requestId);
        if (this.closeApproval(approvalId)) {
          this.emitter.emit({ type: "approval_closed", approvalId });
        }
        return;
      }
      case "turn/started":
      case "turn/completed": {
        const { threadId, turn } = message.params;
        if (threadId !== this.threadId) {
          if (await this.isOurs(threadId))
            this.report.subagents.follow(threadId, turn);
          return;
        }
        const isOver = message.method === "turn/completed";
        if (isOver && this.isOurTurn({ threadId, turnId: turn.id }))
          await this.complete(turn);
      }
    }
  }

  private isOurTurn(from: { threadId: string; turnId: string }): boolean {
    return from.threadId === this.threadId && from.turnId === this.turnId;
  }

  /** Subagents have sessions of their own, and their changes need approval too. */
  private noteFiles(item: ThreadItem): void {
    if (item.type === "fileChange") {
      this.changes.set(item.id, item.changes);
    }
  }

  private async ask(request: ServerRequest): Promise<void> {
    const codex = this.connection!;
    if (!(await this.isOurs(request.params?.threadId))) return;
    const approval = this.approvalFor(request);
    if (!approval) {
      // The desktop client may know what to do with it.
      const waitMs = codex.shared ? this.timing.answerMs : 0;
      setTimeout(() => codex.refuse(request.id), waitMs).unref();
      return;
    }
    this.show(this.approvalIdOf(request.id), {
      approval,
      answer: (result) => codex.respond(request.id, result),
      itemId: approval.isCut ? undefined : this.itemOf(request),
    });
  }

  private show(id: string, open: OpenApproval): void {
    this.approvals.set(id, open);
    if (open.itemId) this.report.setWaiting(open.itemId, true);
    this.emitter.emit({
      type: "approval",
      request: { ...open.approval.request, id },
    });
  }

  /** Returns false when it was not open. */
  private closeApproval(id: string): boolean {
    const itemId = this.approvals.get(id)?.itemId;
    if (itemId) this.report.setWaiting(itemId, false);
    return this.approvals.delete(id);
  }

  /** The item that waits for the answer, if Codex has told about one. */
  private itemOf({ method, params }: ServerRequest): string | undefined {
    switch (method) {
      case "mcpServer/elicitation/request": {
        // Without a tool, the server asks in the middle of its work.
        const tool = params._meta?.tool_name;
        return tool && this.report.openCall(params.serverName, tool);
      }
      case "item/commandExecution/requestApproval":
        // The command that gets this input is at work already.
        return params.kind === "writeStdin" ? undefined : params.itemId;
      default:
        return params.itemId;
    }
  }

  private approvalFor(request: ServerRequest): PendingApproval | undefined {
    const changes =
      request.method === "item/fileChange/requestApproval"
        ? this.changes.get(request.params.itemId)
        : undefined;
    try {
      return toApproval(request, changes ?? [], this.connection!.shared);
    } catch {
      return undefined; // A newer Codex can ask in a way Porta does not know.
    }
  }

  /** Stays the same when Porta joins the turn again after a restart. */
  private approvalIdOf(requestId: RequestId): string {
    return `${this.turnId}:${requestId}`;
  }

  /** The shared server tells every client about any subagent. */
  private async isOurs(threadId: string | undefined): Promise<boolean> {
    const codex = this.connection!;
    if (!codex.shared) return true;
    let ancestor: string | null | undefined = threadId;
    while (ancestor && !this.threads.has(ancestor)) {
      ancestor = this.otherThreads.has(ancestor)
        ? null
        : await codex
            .request<{ thread: Thread }>("thread/read", { threadId: ancestor })
            .then(
              ({ thread }) => thread.parentThreadId,
              () => undefined,
            );
    }
    if (ancestor) this.threads.add(threadId!);
    // `null` is a session without a parent. Otherwise Codex did not answer.
    else if (ancestor === null) this.otherThreads.add(threadId!);
    return !!ancestor;
  }

  // ── The end ──

  private async complete(turn: Turn): Promise<void> {
    if (turn.status === "completed")
      this.emitter.emit({ type: "accepted", nativeTurnId: turn.id });
    const result = this.resultOf(turn);
    if (result.status === "interrupted" && this.goesOnAlone) {
      result.status = "canceled";
      result.notice = "It was stopped in another Codex client.";
    }
    await this.end(result, true);
  }

  private resultOf({ status, error }: Turn): RunResult {
    const text = this.report.answer(
      status === "completed",
      "send" in this.task && this.task.send.finalOnly,
    );
    if (status === "completed") return { status, text };
    if (status === "failed") {
      const code = error?.codexErrorInfo;
      return {
        status,
        text,
        error: providerFailure(
          failureMessage(error),
          code == null || code === "other"
            ? undefined
            : code === "usageLimitExceeded",
          this.quotaReset,
        ),
      };
    }
    return {
      status: this.stopReason === "canceled" ? "canceled" : "interrupted",
      text,
    };
  }

  /** The turn goes no further, but Codex did not say so itself. */
  private async breakOff(reason: unknown): Promise<void> {
    const text = this.report.answer(false);
    const error = toRunError(reason);
    // Porta cannot look any more, but the prompt is still where it was.
    if (this.goesOnAlone && error.code === "agent_error")
      error.code = "connection_lost";
    const isLost =
      error.code === "connection_lost" || error.code === "server_stopped";
    if (this.stopReason !== "canceled") {
      const status = isLost ? "interrupted" : "failed";
      return this.end({ status, text, error });
    }
    return this.end(
      isLost && this.goesOnAlone
        ? { status: "interrupted", text, error: stopUnconfirmed("Codex") }
        : { status: "canceled", text },
    );
  }

  private async end(result: RunResult, turnEnded = false): Promise<void> {
    this.takeToolsBack();
    this.approvals.clear();
    this.catchingUp = false;
    const status = result.status === "canceled" ? "canceled" : "interrupted";
    const { subagents } = this.report;
    const left = this.report.settle(status).map(firstLine);
    const size = subagents.ownedTurns.length;
    if (size > 0) left.push(amountOf(size, "subagent"));
    if (result.status === "completed" && left.length > 0) {
      result.notice = `This was still running when Codex answered, and Porta cannot keep it running: ${left.join(", ")}`;
    }
    // The next prompt can follow at once, so the session has to be free first.
    await this.release(turnEnded);
    // Only a process of its own has surely taken the subagents with it.
    subagents.leave(this.connection?.shared === false ? status : undefined);
    this.emitter.finish(result);
  }

  private release(turnEnded = false): Promise<void> | undefined {
    if (!this.connection) return;
    return (this.closing ??= this.closeConnection(this.connection, turnEnded));
  }

  private async closeConnection(codex: CodexConnection, turnEnded: boolean) {
    this.closeAfterGrace();
    const cleanup: Promise<unknown>[] = [];
    const approvalsReviewer = this.previousReviewer;
    // An unfinished turn can keep running on a shared server. Never switch
    // that turn from manual to automatic review when Porta disconnects.
    if (approvalsReviewer && (turnEnded || approvalsReviewer === "user")) {
      cleanup.push(
        codex
          .request("thread/settings/update", {
            threadId: this.threadId,
            approvalsReviewer,
          })
          .catch(() => {}),
      ); // The session may already have closed.
    }
    // Dispatch both before waiting: neither may exhaust the other's grace.
    if (turnEnded && codex.shared) cleanup.push(this.stopSubagents(codex));
    await Promise.all(cleanup);
    if (!codex.isOver) await codex.close();
    clearTimeout(this.graceTimer);
  }

  /** On the shared server, they would go on where nobody sees them. */
  private async stopSubagents(codex: CodexConnection): Promise<void> {
    await Promise.all(
      this.report.subagents.ownedTurns.map(async ([threadId, turnId]) => {
        // A freshly spawned child may not have announced or even begun
        // its first turn yet. Never move on to a different turn on retry.
        let check = !turnId;
        while (!codex.isOver) {
          try {
            if (check) {
              const { thread, turn } = await newestTurn(codex, threadId);
              if (!turnId && thread.parentThreadId !== this.threadId) return;
              if (turn && turnId && turn.id !== turnId) return;
              if (
                turn &&
                this.report.subagents.isPreviousTurn(
                  threadId,
                  turn.id,
                  !turnId && hasEnded(turn),
                )
              ) {
                await delay(50);
                continue;
              }
              if (turn && hasEnded(turn)) {
                this.report.subagents.follow(threadId, turn);
                return;
              }
              turnId ??= turn?.id;
            }
            if (turnId) {
              await codex.request("turn/interrupt", { threadId, turnId });
              return;
            }
          } catch {
            // As for the parent, Codex can refuse until work really begins.
            if (codex.isOver) return;
          }
          check = true;
          await delay(50);
        }
      }),
    );
  }

  private closeAfterGrace(): void {
    this.graceTimer ??= setTimeout(
      () => void this.connection?.close(),
      this.timing.graceMs,
    );
  }
}

const ANSWERED_ELSEWHERE =
  "This session is open in another Codex window, so Codex answers there, with the settings of that window. If it needs your permission, or if you want to stop it, go there.";

/** What keeps another client from taking a prompt, if anything does. */
function whyWaiting(
  newest: Turn | undefined,
  {
    isBusy,
    isBehind,
    isStuck = false,
  }: { isBusy: boolean; isBehind: boolean; isStuck?: boolean },
): string | undefined {
  if (isBusy)
    return "Codex is still busy in its other window, or waits there for your answer. It gets this message afterwards.";
  if (isBehind)
    return "Codex has a goal or other messages left in this session. Open the session in Codex, and this message comes after them.";
  if (newest?.status === "interrupted" && hasEnded(newest))
    return "Codex was stopped. If that was in its other window, it gets this message when you go on there, or when you close that window.";
  return isStuck
    ? "Codex does not take this message in its other window. Close that window, and it goes on here."
    : undefined;
}

const stopElsewhere: RunError = {
  code: "stop_unconfirmed",
  message:
    "Only the other Codex window can stop this. Look there whether Codex still works on it before you ask again.",
};
const closedElsewhere: RunError = {
  code: "unfinished",
  message:
    "The other Codex window was closed before Codex was done. Check what it did before you ask again.",
};
const takenOut: RunResult = {
  status: "canceled",
  text: "",
  notice: "This message was taken out of the queue in another Codex client.",
};
const notReceived: RunResult = {
  status: "interrupted",
  text: "",
  error: {
    code: "server_stopped",
    message: "Codex did not get this message. You can send it again.",
  },
};

/** What can go back to the user's settings while the turn is still running. */
function settingsOf(opened: OpenedThread, overrides: RunRequest): object {
  const { thread, approvalPolicy, model, sandbox } = opened;
  const profile = opened.activePermissionProfile;
  return {
    threadId: thread.id,
    approvalPolicy,
    ...(overrides.model ? { model } : {}),
    ...(overrides.effort ? { effort: opened.reasoningEffort ?? null } : {}),
    ...(profile ? { permissions: profile.id } : { sandboxPolicy: sandbox }),
  };
}

const EVERYTHING: SandboxPolicy = { type: "dangerFullAccess" };
const READ_ONLY: SandboxPolicy = { type: "readOnly", networkAccess: false };
const PROJECT_ONLY: SandboxPolicy = {
  type: "workspaceWrite",
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false,
};

/**
 * What a turn may do. Without a `sandboxPolicy`, the session's own rules stay in
 * force. They can open more folders, or close some.
 */
function rulesFor(
  access: AccessLevel,
  { sandbox, approvalPolicy, activePermissionProfile: profile }: OpenedThread,
): {
  approvalPolicy: string;
  approvalsReviewer: string;
  sandboxPolicy?: SandboxPolicy;
} {
  // Whom Codex asks. With "auto_review", another agent of its own comes first.
  const approvalsReviewer = access === "auto" ? "auto_review" : "user";
  if (access === "full") {
    return {
      approvalPolicy: "never",
      approvalsReviewer,
      sandboxPolicy: EVERYTHING,
    };
  }
  // Can hide files, and with a policy of Porta's Codex could read them all.
  const isUsersOwn = !!profile && !profile.id.startsWith(":");
  if (access === "edit" || access === "auto") {
    const fits =
      sandbox.type === "workspaceWrite" ||
      (isUsersOwn && sandbox.type === "readOnly");
    return {
      approvalPolicy: "on-request",
      approvalsReviewer,
      ...(fits ? {} : { sandboxPolicy: PROJECT_ONLY }),
    };
  }
  const fits = sandbox.type === "readOnly";
  // Then Codex asks before every command and edit, whatever the sandbox allows.
  const asksForAll = approvalPolicy === "untrusted" || (isUsersOwn && !fits);
  return {
    approvalPolicy: asksForAll ? "untrusted" : "on-request",
    approvalsReviewer,
    ...(fits || isUsersOwn ? {} : { sandboxPolicy: READ_ONLY }),
  };
}

function firstLine(text: string): string {
  const [line, ...others] = text.trim().split("\n");
  const start = line.slice(0, 100);
  return start === line && others.length === 0 ? line : `${start}…`;
}

function failureMessage(error: Turn["error"]): string {
  if (!error) return "Codex could not finish this turn.";
  // Codex only repeats what the server said, and that is no help here.
  return error.message.includes("401 Unauthorized")
    ? `Codex is not signed in, or its key was refused. Run "codex login" in a terminal on its machine, and try again. ${error.message}`
    : error.message;
}

/** Pictures first, as Codex's own clients do it. */
function inputOf(request: RunInput): object[] {
  const text = wholePrompt(request);
  return [
    ...(request.images ?? []).map(({ mimeType, data }) => ({
      type: "image",
      url: `data:${mimeType};base64,${data}`,
    })),
    ...(text ? [{ type: "text", text, text_elements: [] }] : []),
  ];
}

function isPromptOf(task: Task, { clientId, content }: UserMessage): boolean {
  if ("lookUp" in task) return clientId === task.lookUp.promptId;
  if (clientId) return clientId === task.send.promptId;
  // An older Codex does not note the ID.
  const text = content.flatMap((part) => part.text ?? []).join("");
  return text === wholePrompt(task.send);
}

const isDone = (item: ThreadItem): boolean =>
  !("status" in item) || item.status !== "inProgress";
