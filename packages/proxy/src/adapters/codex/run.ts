/**
 * One turn of a Codex session: sends the prompt or looks it up again, follows
 * the turn, and lets go of the session when it is over.
 */

import { stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { AccessLevel, ApprovalResponse } from "../../contract/index.js";
import { RunEmitter } from "../run-emitter.js";
import {
  AdapterError,
  stopUnconfirmed,
  toRunError,
  type AdapterRun,
  type RecoverRequest,
  type RunListener,
  type RunRequest,
  type RunResult,
  wholePrompt,
} from "../types.js";
import { toApproval, type PendingApproval } from "./approvals.js";
import type { CodexConnection, ConnectionEvents } from "./connection.js";
import { promptIdOf, type UserMessage } from "./messages.js";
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
import { findTurn, itemsOf } from "./sessions.js";
import { TurnReport } from "./turn-report.js";

/** The ways to reach Codex. */
export interface CodexServers {
  /** The shared server when one is running, else a process for this run alone. */
  open(events: ConnectionEvents): Promise<CodexConnection>;
  /** Undefined when no shared server is running. */
  joinShared(events: ConnectionEvents): Promise<CodexConnection | undefined>;
  lookUp<T>(question: (codex: CodexConnection) => Promise<T>): Promise<T>;
}

/** Only the first one ever sends a prompt. */
export type Task = { send: RunRequest } | { lookUp: RecoverRequest };

export class CodexRun implements AdapterRun {
  private readonly emitter: RunEmitter;
  private readonly report: TurnReport;
  private readonly events: ConnectionEvents = {
    onMessage: (message) => this.next(() => this.receive(message)),
    onClose: (reason) => this.next(() => this.breakOff(reason)),
  };
  private steps: Promise<void> = Promise.resolve();
  private connection: CodexConnection | undefined;
  private threadId = "";
  /** Not certain to be the run's own turn until the prompt is accepted. */
  private turnId = "";
  /** Codex can have the prompt. */
  private isSent: boolean;
  /** The sessions of this run: its own and those of its subagents. */
  private readonly threads = new Set<string>();
  /** Sessions on the shared server that have nothing to do with this run. */
  private readonly otherThreads = new Set<string>();
  private readonly approvals = new Map<
    string,
    { requestId: RequestId; approval: PendingApproval }
  >();
  /** By item ID, because a request to change files does not name them. */
  private readonly changedFiles = new Map<string, string[]>();
  /** Set until Codex has repeated the requests that are still open. */
  private catchingUp: boolean;
  private stopReason: "canceled" | "server_stopped" | undefined;
  private graceTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly task: Task,
    listener: RunListener,
    private readonly servers: CodexServers,
    private readonly timing: { graceMs: number; answerMs: number },
  ) {
    this.emitter = new RunEmitter(listener);
    this.report = new TurnReport(this.emitter, "lookUp" in task);
    this.catchingUp = this.isSent = "lookUp" in task;
    this.next(() =>
      "send" in task ? this.send(task.send) : this.lookUp(task.lookUp),
    );
  }

  async cancel(): Promise<void> {
    if (this.stopReason || this.emitter.finished) return;
    this.stopReason = "canceled";
    this.closeAfterGrace();
    // Without a turn, `send` notices at its next step.
    if (this.turnId) void this.interrupt();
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
    this.approvals.delete(approvalId);
    this.connection?.respond(open.requestId, result);
  }

  /** Porta stops. A turn on the shared server goes on without it. */
  async stop(): Promise<void> {
    this.stopReason ??= "server_stopped";
    await this.connection?.close();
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
    const { nativeSessionId, copy, promptId, access, model } = request;
    if (!nativeSessionId) await requireFolder(request.cwd);
    const codex = await this.servers.open(this.events);
    this.connection = codex;
    this.checkWanted();
    if (nativeSessionId && !copy)
      await requireNoOwnPlans(codex, nativeSessionId);
    const opened = await openSession(codex, request);
    this.checkWanted();
    if (opened.thread.status.type === "active") {
      throw new AdapterError(
        "session_busy",
        "Codex is still working in this session. Wait until it is done, or continue in a copy.",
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
    this.isSent = true;
    const { turn } = await codex.request<{ turn: Turn }>("turn/start", {
      threadId: this.threadId,
      clientUserMessageId: promptId,
      input: inputOf(request),
      // Codex can also let another agent approve. In Porta only the human may.
      approvalsReviewer: "user",
      ...rulesFor(access, opened),
      ...(model ? { model } : {}),
    });
    // This only counts for later turns. The user can start one in another client
    // as soon as this one is over, so it cannot wait until then.
    codex
      .request("thread/settings/update", settingsOf(opened, !!model))
      .catch(() => {});
    this.turnId = turn.id;
    if (this.stopReason === "canceled") void this.interrupt();
  }

  private checkWanted(): void {
    if (this.stopReason)
      throw new AdapterError("server_stopped", "Porta was stopped.");
  }

  /**
   * The first message of a turn tells which client started it. When two clients
   * start one at the same moment, Codex adds the second message to the turn of
   * the first client, and answers with that turn.
   */
  private async identify(message: UserMessage): Promise<void> {
    if (this.emitter.promptAccepted) return;
    if (isPromptOf(this.task, message)) return this.accept();
    this.turnId = "";
    if ("lookUp" in this.task)
      return this.readBack(this.connection!, this.task.lookUp);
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
    this.emitter.emit({ type: "accepted", nativeTurnId: this.turnId });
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

  // ── A prompt from before a restart ──

  private async lookUp(request: RecoverRequest): Promise<void> {
    if (!request.nativeSessionId)
      return this.end({ status: "interrupted", text: "" });
    this.threadId = request.nativeSessionId;
    this.threads.add(this.threadId);
    this.connection = await this.servers.joinShared(this.events);
    // Only a person stops the turn itself.
    if (this.stopReason === "server_stopped") this.checkWanted();
    if (!this.connection) {
      await this.servers.lookUp((codex) => this.readBack(codex, request));
    } else if (!(await this.rejoin(this.connection, request))) {
      await this.readBack(this.connection, request);
    }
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
    // Codex can take a while before it notes the first message.
    const isOpen = !turn.items.some(({ type }) => type === "userMessage");
    if (!isOurs && !isOpen) return false;

    this.emitter.emit({ type: "session", nativeSessionId: threadId });
    this.turnId = turn.id;
    if (isOurs) this.accept();
    for (const item of turn.items) {
      this.report.update(
        item,
        !("status" in item) || item.status !== "inProgress",
      );
    }
    // Codex repeats the open requests of a session to whoever joins it.
    const { data } = await codex.request<Page<Thread>>("thread/list", {
      ancestorThreadId: threadId,
      limit: 100,
    });
    for (const { id, status } of data) {
      if (status.type === "active" && (await this.isOurs(id))) {
        await this.joinSession(codex, id);
      }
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

  private async readBack(
    codex: CodexConnection,
    request: RecoverRequest,
  ): Promise<void> {
    const { threadId } = this;
    const wasThere = request.nativeTurnId !== undefined;
    const turn = await findTurn(codex, threadId, (entry) =>
      isTurnOf(request, entry),
    ).catch((err) => {
      // Codex does not keep a new session that never got a prompt.
      if (wasThere || toRunError(err).code !== "session_not_found") throw err;
      return undefined;
    });
    if (!turn) {
      const message = "Codex did not get this message. You can send it again.";
      await this.end({
        status: "interrupted",
        text: "",
        // The user can take back a turn that Codex had.
        error: wasThere ? undefined : { code: "server_stopped", message },
      });
      return;
    }
    this.emitter.emit({ type: "session", nativeSessionId: threadId });
    this.emitter.emit({ type: "accepted", nativeTurnId: turn.id });
    for (const item of await itemsOf(codex, threadId, turn))
      this.report.update(item, true);
    await this.end(this.resultOf(turn));
  }

  // ── What Codex sends ──

  private async receive(message: Notification | ServerRequest): Promise<void> {
    if ("id" in message) return this.ask(message);
    switch (message.method) {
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
        if (this.approvals.delete(approvalId)) {
          this.emitter.emit({ type: "approval_closed", approvalId });
        }
        return;
      }
      case "turn/completed": {
        const { threadId, turn } = message.params;
        if (this.isOurTurn({ threadId, turnId: turn.id }))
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
      this.changedFiles.set(item.id, item.changes.map(describeChange));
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
    const id = this.approvalIdOf(request.id);
    this.approvals.set(id, { requestId: request.id, approval });
    this.emitter.emit({
      type: "approval",
      request: { ...approval.request, id },
    });
  }

  private approvalFor(request: ServerRequest): PendingApproval | undefined {
    const files =
      request.method === "item/fileChange/requestApproval"
        ? this.changedFiles.get(request.params.itemId)
        : undefined;
    try {
      return toApproval(request, files ?? [], this.connection!.shared);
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
    if (result.status === "interrupted" && this.connection!.shared) {
      result.status = "canceled";
      result.notice = "It was stopped in another Codex client.";
    }
    await this.end(result);
  }

  private resultOf({ status, error }: Turn): RunResult {
    const text = this.report.answer(status === "completed");
    if (status === "completed") return { status, text };
    if (status === "failed") {
      return {
        status,
        text,
        error: { code: "agent_error", message: failureMessage(error) },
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
    const isLost =
      error.code === "connection_lost" || error.code === "server_stopped";
    if (this.stopReason !== "canceled") {
      const status = isLost ? "interrupted" : "failed";
      return this.end({ status, text, error });
    }
    // The shared server does not need Porta to go on with a turn.
    const mayGoOn = isLost && this.isSent && this.connection?.shared;
    return this.end(
      mayGoOn
        ? { status: "interrupted", text, error: stopUnconfirmed("Codex") }
        : { status: "canceled", text },
    );
  }

  private async end(result: RunResult): Promise<void> {
    this.approvals.clear();
    this.catchingUp = false;
    const commands = this.report.settle(
      result.status === "canceled" ? "canceled" : "interrupted",
    );
    if (result.status === "completed" && commands.length > 0) {
      result.notice = `This was still running when Codex answered, and Porta cannot keep it running: ${commands.map(firstLine).join(", ")}`;
    }
    // The next prompt can follow at once, so the session has to be free first.
    this.closeAfterGrace();
    await this.connection?.close();
    clearTimeout(this.graceTimer);
    this.emitter.finish(result);
  }

  private closeAfterGrace(): void {
    this.graceTimer ??= setTimeout(
      () => void this.connection?.close(),
      this.timing.graceMs,
    );
  }
}

/** Codex would start in a folder that is not there, and every command would fail. */
async function requireFolder(cwd: string | undefined): Promise<void> {
  const isFolder = await stat(cwd ?? "").then(
    (entry) => entry.isDirectory(),
    () => false,
  );
  if (!isFolder) {
    throw new AdapterError(
      "agent_error",
      cwd
        ? `There is no folder ${cwd} on this machine. Choose another project.`
        : "Codex needs a project folder for a new session. Choose one.",
    );
  }
}

/**
 * Codex starts turns by itself in a session with a goal or queued messages.
 * The prompt would become part of a turn with other access rights, and a queued
 * message would be lost when Porta leaves.
 */
async function requireNoOwnPlans(
  codex: CodexConnection,
  threadId: string,
): Promise<void> {
  const [goal, queue] = await Promise.allSettled([
    codex.request<{ goal: { status: string } | null }>("thread/goal/get", {
      threadId,
    }),
    codex.request<Page<unknown>>("thread/queue/list", { threadId, limit: 1 }),
  ]);
  // An older Codex knows neither. An unknown session is reported on opening it.
  if (goal.status === "fulfilled" && goal.value.goal?.status === "active") {
    throw new AdapterError(
      "session_busy",
      "Codex is working towards a goal in this session. Pause the goal in Codex, or continue in a copy.",
    );
  }
  if (queue.status === "fulfilled" && queue.value.data.length > 0) {
    throw new AdapterError(
      "session_busy",
      "Messages are waiting in the queue of this session. Send or delete them in Codex, or continue in a copy.",
    );
  }
}

/** Codex keeps the settings of a turn, so the user's own have to be put back. */
function settingsOf(opened: OpenedThread, withModel: boolean): object {
  const { thread, approvalPolicy, approvalsReviewer, model, sandbox } = opened;
  const profile = opened.activePermissionProfile;
  return {
    threadId: thread.id,
    approvalPolicy,
    approvalsReviewer,
    ...(withModel ? { model } : {}),
    ...(profile ? { permissions: profile.id } : { sandboxPolicy: sandbox }),
  };
}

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
): { approvalPolicy: string; sandboxPolicy?: SandboxPolicy } {
  // Can hide files, and with a policy of Porta's Codex could read them all.
  const isUsersOwn = !!profile && !profile.id.startsWith(":");
  if (access === "edit") {
    const fits =
      sandbox.type === "workspaceWrite" ||
      (isUsersOwn && sandbox.type === "readOnly");
    return {
      approvalPolicy: "on-request",
      ...(fits ? {} : { sandboxPolicy: PROJECT_ONLY }),
    };
  }
  const fits = sandbox.type === "readOnly";
  // Then Codex asks before every command and edit, whatever the sandbox allows.
  const asksForAll = approvalPolicy === "untrusted" || (isUsersOwn && !fits);
  return {
    approvalPolicy: asksForAll ? "untrusted" : "on-request",
    ...(fits || isUsersOwn ? {} : { sandboxPolicy: READ_ONLY }),
  };
}

function describeChange({ path, kind }: FileChange): string {
  if (kind.move_path) return `${path} → ${kind.move_path}`;
  return kind.type === "delete" ? `${path} (delete)` : path;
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
function inputOf(request: RunRequest): object[] {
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

function isTurnOf(
  { nativeTurnId, promptId }: RecoverRequest,
  turn: Turn,
): boolean {
  return turn.id === nativeTurnId || promptIdOf(turn.items) === promptId;
}
