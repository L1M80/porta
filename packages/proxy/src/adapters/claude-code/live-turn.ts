import { randomUUID } from "node:crypto";
import type {
  ActivityItem,
  ApprovalResponse,
  ItemStatus,
} from "../../contract/index.js";
import type { RunEmitter } from "../run-emitter.js";
import { approvalFor, permissionFor, permissionToWrite } from "./approvals.js";
import {
  asRecord,
  asRecords,
  asText,
  contentBlocks,
  type Json,
} from "./json.js";
import {
  afterTask,
  hasStarted,
  hasStartedBefore,
  MESSAGE_TOOL,
  messageTo,
} from "./subagents.js";
import {
  endOfWork,
  isInBackground,
  startedItem,
  withResult,
} from "./tool-items.js";
import { UsageCount } from "./usage.js";

interface LiveTurnOptions {
  launch: { sessionId: string; transcript?: string; cwd: string };
  promptId: string;
  emitter: RunEmitter;
  send: (line: Json) => void;
  /** Called when Claude Code has nothing more to say. */
  onDone: () => void;
  followUpMs: number;
}

/** Reports what Claude Code prints while it works on one prompt. */
export class LiveTurn {
  /** How the turn went, as far as Claude Code has said. */
  result: Json | undefined;
  /** A rejected usage window, not a request-per-minute throttle. */
  rejectedWindow?: { resetsAt?: number };
  /** Changes when the human sends "/clear", which starts an empty session. */
  sessionId: string;
  private isIdle = true;
  private isInterrupted = false;
  private backgroundTasks: Json[] = [];
  /** A shell started in the background (e.g. a server) need not ever exit. */
  private readonly independentShells = new Set<string>();
  private doneTimer: ReturnType<typeof setTimeout> | undefined;

  /** The answer so far. */
  private readonly texts: string[] = [];
  /**
   * How many of these texts are safe, because a turn ended after them. The
   * others were only written on the way if another tool call follows.
   */
  private answered = 0;
  private movedTexts = 0;
  /** Tool calls by their ID. */
  private readonly items = new Map<string, ActivityItem>();
  /** IDs of the calls whose work goes on after their result. */
  private readonly inBackground = new Set<string>();
  /** Open permission requests by their ID. */
  private readonly requests = new Map<string, Json>();
  private readonly usage = new UsageCount();
  private messageId = "";
  private readonly pending = new Map<
    string,
    {
      resolve: () => void;
      reject: (reason: Error) => void;
    }
  >();

  constructor(private readonly options: LiveTurnOptions) {
    this.sessionId = options.launch.sessionId;
  }

  get awaitingUpdate(): boolean {
    return this.pending.size > 0;
  }

  /** Whether the agent itself has called this tool, and not a subagent. */
  hasCalled(callId: string): boolean {
    return this.items.has(callId);
  }

  /** Native human input lets Claude move eligible work out of the way. */
  async steer(uuid: string, content: Json[]): Promise<boolean> {
    if (
      !this.options.emitter.promptAccepted ||
      this.options.emitter.finished ||
      this.isInterrupted ||
      (this.result && !this.hasBackgroundWork)
    )
      return false;
    await new Promise<void>((resolve, reject) => {
      this.pending.set(uuid, { resolve, reject });
      this.options.send({
        type: "user",
        priority: "now",
        origin: { kind: "human" },
        uuid,
        session_id: "",
        parent_tool_use_id: null,
        message: { role: "user", content },
      });
    });
    return true;
  }

  private confirm(uuid: string): void {
    if (!this.pending.has(uuid)) return;
    this.pending.get(uuid)!.resolve();
    this.pending.delete(uuid);
    this.options.emitter.emit({ type: "steer_started", promptId: uuid });
    clearTimeout(this.doneTimer);
    // If the preceding answer won the race, Claude starts a second response
    // in this process. Do not post the superseded text or its handoffs.
    if (this.result) {
      this.result = undefined;
      this.texts.length = this.answered = 0;
      this.options.emitter.setDraft("");
    }
  }

  receive(line: Json): void {
    const isFromSubagent = Boolean(line.parent_tool_use_id);
    switch (line.type) {
      case "rate_limit_event": {
        if (isFromSubagent) return;
        const info = asRecord(line.rate_limit_info);
        this.rejectedWindow =
          info.status === "rejected" &&
          /^(five_hour|seven_day(?:_\w+)?)$/.test(asText(info.rateLimitType))
            ? {
                resetsAt:
                  typeof info.resetsAt === "number" ? info.resetsAt : undefined,
              }
            : undefined;
        return;
      }
      case "command_lifecycle":
        if (line.command_uuid === this.options.promptId) this.onAccepted();
        // "queued" is the CLI's receipt. "started" can come much later,
        // after a long tool call, so keep the process open until then.
        else if (line.state === "queued")
          this.pending.get(asText(line.command_uuid))?.resolve();
        else if (line.state === "started" || line.state === "completed")
          this.confirm(asText(line.command_uuid));
        return;
      case "system":
        return this.onSystem(line);
      case "stream_event":
        if (!isFromSubagent) this.onStream(asRecord(line.event));
        return;
      case "assistant":
        return this.onMessage(asRecord(line.message), isFromSubagent);
      case "user":
        if (!isFromSubagent) this.confirm(asText(line.uuid));
        if (!isFromSubagent) this.onToolResult(line);
        return;
      case "control_request":
        return this.onRequest(asText(line.request_id), asRecord(line.request));
      case "control_cancel_request":
        return this.onRequestWithdrawn(asText(line.request_id));
      case "result":
        if (Array.isArray(line.user_message_uuids))
          for (const id of line.user_message_uuids) this.confirm(asText(id));
        this.result = line;
        this.usage.settle(asRecord(line.model_usage_since_last_result));
        this.reportUsage();
        return this.endWhenIdle();
    }
  }

  /** Throws when the request is not open or the response does not fit it. */
  respond(approvalId: string, response: ApprovalResponse): void {
    const request = this.requests.get(approvalId);
    if (!request) throw new Error("This request is no longer open.");
    const permission = permissionFor(request, response);
    this.requests.delete(approvalId);
    this.setStatus(
      asText(request.tool_use_id),
      permission.behavior === "allow" ? "running" : "canceled",
    );
    this.answer(approvalId, permission);
  }

  /** Asks Claude Code to end the turn now. */
  interrupt(): void {
    this.isInterrupted = true;
    this.options.send({
      type: "control_request",
      request_id: randomUUID(),
      request: { subtype: "interrupt" },
    });
  }

  /** The process is gone. Whatever is still open stays unfinished. */
  close(status: ItemStatus): void {
    clearTimeout(this.doneTimer);
    for (const pending of this.pending.values())
      pending.reject(new Error("Claude Code did not confirm the follow-up."));
    this.pending.clear();
    this.requests.clear();
    for (const [id, item] of this.items) {
      const last = endOfWork(item, status);
      if (last !== item) this.setItem(id, last);
    }
  }

  private onAccepted(): void {
    const { emitter, launch, promptId } = this.options;
    emitter.emit({
      type: "session",
      nativeSessionId: this.sessionId,
      cwd: launch.cwd,
    });
    emitter.emit({ type: "accepted", nativeTurnId: promptId, canSteer: true });
  }

  private onSystem(line: Json): void {
    switch (line.subtype) {
      case "init":
        this.sessionId = asText(line.session_id) || this.sessionId;
        // Confirms the prompt in versions without "command_lifecycle".
        return this.onAccepted();
      case "session_state_changed":
        this.isIdle = line.state === "idle";
        return this.endWhenIdle();
      case "background_tasks_changed":
        this.backgroundTasks = asRecords(line.tasks);
        // Another turn normally begins a moment after a task has ended.
        return this.endWhenIdle(this.options.followUpMs);
      case "task_started":
      case "task_notification": {
        const goesOn = (id: string) => this.inBackground.has(id);
        for (const [id, item] of afterTask(this.items, line, goesOn))
          this.setItem(id, item);
        return;
      }
    }
  }

  private get hasBackgroundWork(): boolean {
    return this.backgroundTasks.some(
      (task) => !this.independentShells.has(asText(task.task_id)),
    );
  }

  /**
   * One prompt can lead to several turns with a result each, because the end
   * of background work starts another one. Only an idle session is done.
   */
  private endWhenIdle(delayMs = 0): void {
    clearTimeout(this.doneTimer);
    if (!this.result || !this.isIdle || this.hasBackgroundWork) return;
    // An earlier result can arrive just before Claude starts the correction.
    this.doneTimer = setTimeout(
      this.options.onDone,
      this.pending.size ? this.options.followUpMs : delayMs,
    );
  }

  // ── Text ──

  private onStream(event: Json): void {
    const { emitter } = this.options;
    switch (event.type) {
      case "message_start": {
        const { id, usage } = asRecord(event.message);
        this.goOn();
        this.messageId = asText(id);
        this.countUsage(this.messageId, asRecord(usage));
        // A request that failed halfway is repeated from its beginning.
        emitter.setDraft(this.texts.join("\n\n"));
        return;
      }
      case "content_block_start":
        if (asRecord(event.content_block).type !== "text") return;
        emitter.setDraft(this.texts.map((text) => `${text}\n\n`).join(""));
        return;
      case "content_block_delta":
        emitter.appendDraft(asText(asRecord(event.delta).text));
        return;
      case "message_delta":
        this.countUsage(this.messageId, asRecord(event.usage));
        return;
    }
  }

  /** Called with each block of a message as soon as it is complete. */
  private onMessage(message: Json, isFromSubagent: boolean): void {
    this.countUsage(asText(message.id), asRecord(message.usage));
    // Claude Code writes its own errors as messages. They are in the result.
    if (isFromSubagent || message.model === "<synthetic>") return;
    this.goOn();
    for (const block of contentBlocks(message)) {
      if (block.type === "text") {
        this.texts.push(asText(block.text));
        this.options.emitter.setDraft(this.texts.join("\n\n"));
      } else if (block.type === "tool_use") {
        this.moveTextToActivity();
        const item = startedItem(block);
        if (item) this.setItem(asText(block.id), item);
      }
    }
  }

  /** Whatever follows a result belongs to another turn. */
  private goOn(): void {
    if (!this.result) return;
    this.result = undefined;
    this.answered = this.texts.length;
  }

  private moveTextToActivity(): void {
    const text = this.texts.splice(this.answered).join("\n\n");
    if (text.trim()) {
      this.options.emitter.emit({
        type: "activity",
        id: `text-${++this.movedTexts}`,
        item: { kind: "agent_message", text, status: "done" },
      });
    }
    this.options.emitter.setDraft(this.texts.join("\n\n"));
  }

  // ── Tools ──

  private onToolResult(line: Json): void {
    const result = asRecord(line.tool_use_result);
    for (const block of contentBlocks(asRecord(line.message))) {
      const id = asText(block.tool_use_id);
      const item = this.items.get(id);
      if (!item) continue;
      // A foreground command moved aside for a correction still belongs to
      // this run. Wait for its notification, not just the early tool result.
      if (
        item.kind === "command" &&
        asText(result.backgroundTaskId) &&
        !result.backgroundedToDeliverMessage
      )
        this.independentShells.add(asText(result.backgroundTaskId));
      if (isInBackground(item, result)) this.inBackground.add(id);
      if (this.inBackground.has(id)) continue;
      // The result of a call that was denied or interrupted only repeats that.
      if (
        item.status === "canceled" ||
        (this.isInterrupted && block.is_error)
      ) {
        // The file can be changed already, for example while a hook looks at it.
        if (item.kind === "file_change" && isCutOff(line, id))
          this.setStatus(id, "interrupted");
        continue;
      }
      this.setItem(id, withResult(item, block, result));
    }
  }

  private setItem(id: string, item: ActivityItem): void {
    this.items.set(id, item);
    this.options.emitter.emit({ type: "activity", id, item });
  }

  private setStatus(id: string, status: ItemStatus): void {
    const item = this.items.get(id);
    if (item) this.setItem(id, { ...item, status });
  }

  // ── Requests to the human ──

  private onRequest(id: string, request: Json): void {
    if (request.subtype !== "can_use_tool") {
      // Claude Code waits for an answer to everything it asks.
      this.options.send({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: id,
          error: "Porta does not support this.",
        },
      });
      return;
    }
    if (request.tool_name === MESSAGE_TOOL) {
      void this.checkMessage(id, request);
      return;
    }
    this.requests.set(id, request);
    this.setStatus(asText(request.tool_use_id), "waiting");
    this.options.emitter.emit({
      type: "approval",
      request: approvalFor(id, request),
    });
  }

  /**
   * Lets the agent go on with its own subagents, but not write to the other
   * sessions of the user. Anything but text can change what a subagent may do.
   */
  private async checkMessage(requestId: string, request: Json): Promise<void> {
    const input = asRecord(request.input);
    const to = asText(input.to);
    // Recent CLIs pass both the public fields and their normalized aliases.
    const isText =
      typeof input.message === "string" &&
      (input.type === undefined || input.type === "message") &&
      (input.recipient_kind === undefined ||
        input.recipient_kind === "agent") &&
      (input.recipient === undefined || input.recipient === to) &&
      (input.content === undefined || input.content === input.message);
    const isAllowed = isText && (await this.isOwnSubagent(to));
    const callId = asText(request.tool_use_id);
    const item = this.items.get(callId);
    if (!isAllowed) this.setStatus(callId, "canceled");
    else if (item?.kind === "subagent")
      this.setItem(callId, messageTo(item, to));
    this.answer(requestId, permissionToWrite(input, isAllowed));
  }

  /** It can be from an earlier turn of the session as well. */
  private async isOwnSubagent(id: string): Promise<boolean> {
    const { transcript } = this.options.launch;
    if (!id) return false;
    if (hasStarted(this.items, id)) return true;
    // If Porta cannot tell, the answer is no.
    return !!transcript && hasStartedBefore(transcript, id).catch(() => false);
  }

  private answer(requestId: string, permission: Json): void {
    this.options.send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: requestId,
        response: permission,
      },
    });
  }

  private onRequestWithdrawn(id: string): void {
    const request = this.requests.get(id);
    if (!request) return;
    this.requests.delete(id);
    this.setStatus(asText(request.tool_use_id), "running");
    this.options.emitter.emit({ type: "approval_closed", approvalId: id });
  }

  // ── Usage ──

  private countUsage(messageId: string, usage: Json): void {
    this.usage.add(messageId, usage);
    this.reportUsage();
  }

  private reportUsage(): void {
    this.options.emitter.emit({ type: "usage", usage: this.usage.total });
  }
}

/** Whether the human stopped a tool while it worked, and not before. */
const isCutOff = ({ tool_result_meta }: Json, id: string): boolean =>
  asRecords(tool_result_meta).some(
    (call) => call.id === id && call.call_ended === "stopped_during_run",
  );
