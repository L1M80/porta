/**
 * An agent that lives in memory and does what a test tells it to.
 *
 * It follows the same rules as the real adapters: a prompt that reached the
 * session is in its history, and recovering a run only reads.
 */

import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { RunEmitter } from "../adapters/run-emitter.js";
import { limitImages } from "../adapters/turn-images.js";
import {
  AdapterError,
  type AdapterRun,
  type AdapterStatus,
  type AgentAdapter,
  type ReadSessionOptions,
  type RecoverRequest,
  type RunListener,
  type RunRequest,
  type RunTools,
  type SessionHistory,
  type SessionPage,
  type SessionQuery,
  type SessionTurn,
  wholePrompt,
} from "../adapters/types.js";
import type {
  ActivityItem,
  AgentCapabilities,
  AgentModels,
  ApprovalRequest,
  ApprovalResponse,
  Attachment,
  RunErrorCode,
  TokenUsage,
} from "../contract/index.js";

export interface ScriptTools {
  tools?: RunTools;
  nativeTurnId: string;
  request: RunRequest;
  /** Everything the agent gets to read. */
  prompt: string;
  /** Replaces the text the agent is writing. */
  write(text: string): void;
  pickUp(promptId: string): void;
  activity(id: string, item: ActivityItem): void;
  usage(usage: TokenUsage): void;
  /** Says why the agent waits. An empty text ends that. */
  hint(text: string): void;
  /** Resolves with the human's answer. Rejects when the run is canceled. */
  ask(request: ApprovalRequest): Promise<ApprovalResponse>;
  /**
   * Withdraws a request, as if it was answered in another client, or with an
   * answer whose receipt was lost.
   */
  closeApproval(approvalId: string, response?: ApprovalResponse): void;
  /** Aborted when the run is canceled or the adapter closes. */
  signal: AbortSignal;
}

/** Returns the final answer. Throwing fails the run. */
export type AgentScript = (tools: ScriptTools) => Promise<string> | string;

/** Porta only asks how much the agent wants to speak. */
export const isBid = (prompt: string): boolean =>
  prompt.includes('Reply only with "Confidence: "');

interface StoredSession {
  id: string;
  title: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  turns: SessionTurn[];
  revision: number;
  /** Another client is at work in it. */
  isInUse: boolean;
  /** Turns that only another client knows of. */
  beside: string[];
  /** Why the agent does not take a prompt in it. */
  refusal?: RunErrorCode;
}

export interface ScriptedAdapterOptions {
  id?: string;
  name?: string;
  handle?: string;
  script?: AgentScript;
}

export class ScriptedAdapter implements AgentAdapter {
  readonly id: string;
  readonly name: string;
  readonly handle: string;
  readonly capabilities: AgentCapabilities = {
    newSessions: true,
    searchContent: true,
    accessLevels: [
      { level: "ask", name: "Careful", description: "Asks for everything" },
      { level: "edit", name: "Writer", description: "Edits project files" },
    ],
  };

  /** Every request to start a run, in order. */
  readonly started: RunRequest[] = [];
  /** Every run that was looked up instead of sent. */
  readonly recovered: RecoverRequest[] = [];
  readonly sessions = new Map<string, StoredSession>();

  script: AgentScript;
  /** A test may opt into live input and control when it is acknowledged. */
  steer?: AdapterRun["steer"];
  /** Ends when the agent confirms that it has the prompt. Can also refuse it. */
  confirm: () => Promise<void> = async () => {};
  /** Throws when the agent does not even start. */
  onStart: () => void = () => {};
  /** A new session is gone unless its first prompt gets through. */
  forgetsEmptySessions = false;
  /** Its folders do not have to exist, unless a test says so. */
  checkFolder: AgentAdapter["checkFolder"];
  currentStatus: AdapterStatus = { state: "ready", version: "1.0.0" };
  currentModels: AgentModels = {
    models: [
      { id: "large", name: "Large", description: "For complex work" },
      { id: "small", name: "Small" },
    ],
    usual: "small",
  };

  private readonly live = new Map<
    string,
    {
      emitters: Set<RunEmitter>;
      abort: AbortController;
      replay: () => void;
      respond: AdapterRun["respond"];
    }
  >();

  constructor(options: ScriptedAdapterOptions = {}) {
    this.id = options.id ?? "scripted";
    this.name = options.name ?? "Scripted";
    this.handle = options.handle ?? this.id;
    this.script = options.script ?? (({ prompt }) => `Echo: ${prompt}`);
  }

  /** What the agent got to read in each run, in order. */
  get prompts(): string[] {
    return this.started.map(wholePrompt);
  }

  /** Adds a session as if it was made in the agent's own client. */
  addSession(input: {
    id: string;
    title?: string;
    cwd?: string;
    turns?: (Pick<SessionTurn, "prompt" | "answer"> & Partial<SessionTurn>)[];
    updatedAt?: string;
  }): void {
    const now = new Date().toISOString();
    this.sessions.set(input.id, {
      id: input.id,
      title: input.title ?? input.id,
      cwd: input.cwd ?? "/work/porta",
      createdAt: now,
      updatedAt: input.updatedAt ?? now,
      turns: (input.turns ?? []).map((turn, index) => ({
        id: `${input.id}-turn-${index + 1}`,
        status: "completed",
        startedAt: input.updatedAt ?? now,
        ...turn,
      })),
      revision: 1,
      isInUse: false,
      beside: [],
    });
  }

  /** Adds a turn as if the human continued in the agent's own client. */
  addTurn(
    sessionId: string,
    prompt: string,
    answer: string,
    images?: Attachment[],
  ): void {
    const session = this.require(sessionId);
    session.turns.push({
      id: randomUUID(),
      status: "completed",
      startedAt: new Date().toISOString(),
      prompt,
      images,
      answer,
    });
    this.touch(session);
  }

  async status(): Promise<AdapterStatus> {
    return this.currentStatus;
  }

  async models(): Promise<AgentModels> {
    return this.currentModels;
  }

  async listSessions(query: SessionQuery): Promise<SessionPage> {
    const text = query.text?.toLowerCase() ?? "";
    const matches = [...this.sessions.values()]
      .filter((session) => {
        if (!query.project) return true;
        return /[\\/]/.test(query.project)
          ? session.cwd === query.project
          : basename(session.cwd).toLowerCase() === query.project.toLowerCase();
      })
      .filter(({ title, cwd, turns }) =>
        [title, basename(cwd), ...turns.flatMap((t) => [t.prompt, t.answer])]
          .join("\n")
          .toLowerCase()
          .includes(text),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      sessions: matches
        .slice(0, query.limit)
        .map((session) => this.describe(session)),
      truncated: matches.length > query.limit,
    };
  }

  async readSession(
    nativeSessionId: string,
    options: ReadSessionOptions,
  ): Promise<SessionHistory | null> {
    const session = this.require(nativeSessionId);
    const { isInUse, beside } = session;
    const revision = JSON.stringify([session.revision, isInUse, beside]);
    if (options.unlessRevision === revision) return null;
    const turns = session.turns.slice(-options.limit);
    return {
      session: this.describe(session),
      turns: limitImages(turns, options.withImages),
      truncated: session.turns.length > options.limit,
      ...(isInUse ? { isInUse } : {}),
      ...(beside.length > 0 ? { beside: [...beside] } : {}),
      revision,
    };
  }

  startRun(
    request: RunRequest,
    listener: RunListener,
    tools?: RunTools,
  ): AdapterRun {
    const emitter = new RunEmitter(listener);
    const emitters = new Set([emitter]);
    const abort = new AbortController();
    const waiting = new Map<string, (response: ApprovalResponse) => void>();
    const current = new Map<string, () => void>();
    const respond: AdapterRun["respond"] = async (approvalId, response) => {
      const answer = waiting.get(approvalId);
      if (!answer) throw new Error("This request is no longer open.");
      answer(response);
    };
    this.started.push(request);

    const broadcast = (key: string, send: (target: RunEmitter) => void) => {
      current.set(key, () => emitters.forEach(send));
      emitters.forEach(send);
    };

    const run = async () => {
      let session: StoredSession;
      try {
        this.onStart();
        session = this.open(request);
      } catch (err) {
        emitter.fail(err);
        return;
      }

      const turn: SessionTurn = {
        id: randomUUID(),
        status: "running",
        startedAt: new Date().toISOString(),
        prompt: wholePrompt(request),
        images: request.images,
        promptId: request.promptId,
        answer: "",
      };
      session.turns.push(turn);
      this.touch(session);
      this.live.set(turn.id, {
        emitters,
        abort,
        replay: () => current.forEach((send) => send()),
        respond,
      });
      broadcast("session", (e) =>
        e.emit({
          type: "session",
          nativeSessionId: session.id,
          cwd: session.cwd,
          ...(!request.nativeSessionId && this.forgetsEmptySessions
            ? { provisional: true }
            : {}),
        }),
      );
      try {
        await this.confirm();
      } catch (err) {
        if (this.forgetsEmptySessions) this.sessions.delete(session.id);
        this.live.delete(turn.id);
        emitters.forEach((e) => e.fail(err));
        return;
      }
      broadcast("accepted", (e) =>
        e.emit({
          type: "accepted",
          nativeTurnId: turn.id,
          ...(this.steer ? { canSteer: true } : {}),
        }),
      );

      const end = (
        status: SessionTurn["status"],
        finish: (e: RunEmitter) => void,
      ) => {
        turn.status = status;
        this.touch(session);
        this.live.delete(turn.id);
        emitters.forEach(finish);
      };

      try {
        abort.signal.throwIfAborted();
        const text = await this.script({
          tools,
          nativeTurnId: turn.id,
          request,
          prompt: wholePrompt(request),
          signal: abort.signal,
          pickUp: (promptId) =>
            broadcast(`steer_started:${promptId}`, (e) =>
              e.emit({ type: "steer_started", promptId }),
            ),
          write: (value) => {
            turn.answer = value;
            broadcast("draft", (e) => e.setDraft(value));
          },
          activity: (id, item) =>
            broadcast(`activity:${id}`, (e) =>
              e.emit({ type: "activity", id, item }),
            ),
          usage: (usage) =>
            broadcast("usage", (e) => e.emit({ type: "usage", usage })),
          hint: (text) =>
            broadcast("hint", (e) => e.emit({ type: "hint", text })),
          closeApproval: (approvalId, response) => {
            waiting.delete(approvalId);
            current.delete(`approval:${approvalId}`);
            emitters.forEach((e) =>
              e.emit({ type: "approval_closed", approvalId, response }),
            );
          },
          ask: (approval) =>
            new Promise((resolve, reject) => {
              waiting.set(approval.id, (response) => {
                waiting.delete(approval.id);
                current.delete(`approval:${approval.id}`);
                resolve(response);
              });
              abort.signal.addEventListener("abort", () =>
                reject(new Error("canceled")),
              );
              broadcast(`approval:${approval.id}`, (e) =>
                e.emit({ type: "approval", request: approval }),
              );
            }),
        });
        if (abort.signal.aborted) throw new Error("canceled");
        turn.answer = text;
        end("completed", (e) => e.finish({ status: "completed", text }));
      } catch (err) {
        if (abort.signal.aborted) {
          end("interrupted", (e) =>
            e.finish({ status: "canceled", text: turn.answer }),
          );
        } else {
          end("failed", (e) => e.fail(err));
        }
      }
    };

    // A real agent never answers within the call that started it.
    queueMicrotask(() => void run());

    return { cancel: async () => abort.abort(), respond, steer: this.steer };
  }

  recoverRun(request: RecoverRequest, listener: RunListener): AdapterRun {
    const emitter = new RunEmitter(listener);
    this.recovered.push(request);
    const session = this.sessions.get(request.nativeSessionId ?? "");
    const turn = session?.turns.find(
      (candidate) =>
        candidate.id === request.nativeTurnId ||
        candidate.promptId === request.promptId,
    );
    const live = turn && this.live.get(turn.id);

    queueMicrotask(() => {
      if (!session || !turn) {
        emitter.finish({ status: "interrupted", text: "" });
        return;
      }
      emitter.emit({
        type: "session",
        nativeSessionId: session.id,
        cwd: session.cwd,
      });
      emitter.emit({ type: "accepted", nativeTurnId: turn.id });
      if (live) {
        live.emitters.add(emitter);
        live.replay();
        return;
      }
      emitter.finish({
        status: turn.status === "completed" ? "completed" : "interrupted",
        text: turn.answer,
      });
    });

    return {
      // A turn that is over stays as it is.
      cancel: async () => live?.abort.abort(),
      respond: async (approvalId, response) => {
        if (!live) throw new Error("This request is no longer open.");
        await live.respond(approvalId, response);
      },
    };
  }

  async close(): Promise<void> {
    for (const run of this.live.values()) run.abort.abort();
  }

  private open(request: RunRequest): StoredSession {
    if (!request.nativeSessionId) return this.create(request);
    const session = this.require(request.nativeSessionId);
    const refusal =
      session.refusal ?? (session.isInUse ? "session_busy" : undefined);
    if (refusal) {
      throw new AdapterError(refusal, `${this.name} did not take the prompt.`);
    }
    return session;
  }

  private create(request: RunRequest): StoredSession {
    const now = new Date().toISOString();
    const session: StoredSession = {
      id: randomUUID(),
      title: wholePrompt(request).slice(0, 40),
      cwd: request.cwd ?? "/work/porta",
      createdAt: now,
      updatedAt: now,
      turns: [],
      revision: 1,
      isInUse: false,
      beside: [],
    };
    this.sessions.set(session.id, session);
    return session;
  }

  private require(id: string): StoredSession {
    const session = this.sessions.get(id);
    if (!session) {
      throw new AdapterError(
        "session_not_found",
        `${this.name} has no session ${id}.`,
      );
    }
    return session;
  }

  private touch(session: StoredSession): void {
    session.revision += 1;
    session.updatedAt = new Date().toISOString();
  }

  private describe(session: StoredSession) {
    return {
      nativeSessionId: session.id,
      title: session.title,
      project: { name: basename(session.cwd), path: session.cwd },
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      activity:
        session.isInUse || session.turns.some((t) => t.status === "running")
          ? ("running" as const)
          : ("idle" as const),
    };
  }
}
