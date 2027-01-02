/**
 * The boundary between Porta and one kind of agent.
 *
 * An adapter discovers and operates the agent's own sessions on one machine
 * and translates its events into the Porta contract. It knows nothing about
 * threads, participants or other agents.
 */

import type {
  AccessLevel,
  ActivityItem,
  AgentCapabilities,
  AgentModels,
  ApprovalRequest,
  ApprovalResponse,
  Attachment,
  NativeSession,
  RunError,
  RunErrorCode,
  TokenUsage,
} from "../contract/index.js";

// ── Sessions ──

export interface AdapterStatus {
  state: "ready" | "unavailable";
  /** Why it is unavailable, written for the person who has to fix it. */
  detail?: string;
  version?: string;
}

/** A session as the adapter sees it. The machine is added by the caller. */
export type AdapterSession = Omit<
  NativeSession,
  "environmentId" | "adapterId" | "threadId"
>;

export interface SessionQuery {
  /**
   * Only sessions of this project. A value with a path separator is an
   * absolute path; anything else is compared with the project name.
   */
  project?: string;
  /**
   * Only sessions with this text in the title or the project's name, or in a
   * message if the agent has `searchContent`.
   */
  text?: string;
  limit: number;
}

export interface SessionPage {
  /** Most recently updated first. */
  sessions: AdapterSession[];
  /** More sessions match than were returned or searched. */
  truncated: boolean;
}

export interface SessionTurn {
  /** Stable across reads. Equals the `nativeTurnId` a run reported. */
  id: string;
  status: "completed" | "running" | "interrupted" | "failed";
  /** ISO 8601. */
  startedAt?: string;
  /** Empty when there is nothing but pictures. */
  prompt: string;
  /** Pictures of the prompt, when they were asked for. */
  images?: Attachment[];
  /** How many more pictures the prompt had. */
  missingImages?: number;
  /** The `promptId` of the run that sent it, when the agent stores one. */
  promptId?: string;
  /** The final answer, or what there is of it when the turn did not finish. */
  answer: string;
}

export interface SessionHistory {
  session: AdapterSession;
  /** Oldest first. */
  turns: SessionTurn[];
  /** Older turns exist but were left out. */
  truncated: boolean;
  /** Another client is at work in it. A run would only be `session_busy`. */
  isInUse?: boolean;
  /**
   * IDs of turns that the next run will not know. Two clients can go on with a
   * session from the same point, and then each has only its own side of it.
   * These can be older than `turns`.
   */
  beside?: string[];
  /** Changes whenever the history changes. */
  revision: string;
}

export interface ReadSessionOptions {
  /** Inputs that belong to existing turns, not private native follow-ups. */
  steerKeys?: string[];
  /** Newest turns to return. */
  limit: number;
  /** Return null when the history still has this revision. */
  unlessRevision?: string;
  /** Return the pictures too, not just how many there are. */
  withImages?: boolean;
}

// ── Runs ──

/** The same input shape at turn start and for a live correction. */
export interface RunInput {
  /**
   * What the agent has to know for the prompt, such as messages of others. It
   * comes before the prompt. The human did not write all of it, so the agent's
   * program must not act on it. For example, "@path" would attach that file.
   */
  context?: string;
  /** Empty when there is nothing but pictures. */
  prompt: string;
  /** What the context calls picture 1 comes first. */
  images?: Attachment[];
  /** A UUID to store with the prompt, where the agent allows it. */
  promptId: string;
}

export interface RunRequest extends RunInput {
  runId: string;
  /** Session to continue. Missing means start a new one. */
  nativeSessionId?: string;
  /** Project directory for a new session. */
  cwd?: string;
  access: AccessLevel;
  /**
   * The human did not ask for this turn. Even with automatic review, ask
   * before handing it to a client where Porta cannot enforce that choice.
   */
  unasked?: boolean;
  /** Only a final answer can carry a decision. Omit commentary and native plans. */
  finalOnly?: boolean;
  /**
   * Not even another agent asked for this turn. It ends as `session_busy` when
   * another client is at work in the session, because the others wait for it.
   */
  optional?: boolean;
  model?: string;
  effort?: string;
}

/** A user correction for one exact turn, without any access overrides. */
export interface SteerRequest extends RunInput {
  nativeTurnId: string;
}

/** Everything the agent gets to read, for agents that take it in one piece. */
export const wholePrompt = ({
  context,
  prompt,
}: Pick<RunInput, "context" | "prompt">): string =>
  context ? `${context}\n\n${prompt}` : prompt;

/** Looks up a run whose events were lost, for example across a restart. */
export interface RecoverRequest {
  /** The live inputs of this particular turn, if any. */
  steerKeys?: string[];
  runId: string;
  /**
   * Missing when Porta lost the run before the agent reported its session. Then
   * only the program on another machine can still know the run, by its ID.
   */
  nativeSessionId?: string;
  /** Missing when Porta stopped before the agent confirmed the prompt. */
  nativeTurnId?: string;
  promptId: string;
}

export interface RunResult {
  status: "completed" | "failed" | "canceled" | "interrupted";
  /** The whole final answer, or the partial text of an unfinished one. */
  text: string;
  error?: RunError;
  /** Something the reader should know although the run went on. */
  notice?: string;
}

export type RunEvent =
  /**
   * Sent before "accepted", as soon as the session is known. The agent forgets
   * a `provisional` one unless it gets the prompt.
   */
  | {
      type: "session";
      nativeSessionId: string;
      cwd?: string;
      provisional?: boolean;
    }
  /**
   * What the human should know while the run goes on. Replaces the last one, and
   * an empty text takes it away.
   */
  | { type: "hint"; text: string }
  /** The agent has the prompt. From here on it must not be sent again. */
  | { type: "accepted"; nativeTurnId: string; canSteer?: boolean }
  /** A live input appeared in the turn, not just in the client's queue. */
  | { type: "steer_started"; promptId: string }
  /** Keep `offset` characters of the current draft, then append `text`. */
  | { type: "draft"; offset: number; text: string }
  /** Same `id` again means the item changed. */
  | { type: "activity"; id: string; item: ActivityItem }
  | { type: "approval"; request: ApprovalRequest }
  /**
   * The agent needs no answer any more. `response` is the answer from Porta
   * that it took, for when the receipt of `respond` was lost. Without it, the
   * request was withdrawn or answered in another client.
   */
  | {
      type: "approval_closed";
      approvalId: string;
      response?: ApprovalResponse;
    }
  /**
   * Total for this run so far. An adapter that joined the run late only counts
   * from there, and says so with `estimated`.
   */
  | { type: "usage"; usage: TokenUsage }
  | { type: "finished"; result: RunResult };

export type RunListener = (event: RunEvent) => void;

/** Tools available only to the agent in one running turn. */
export interface RunTools {
  definitions: {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    readOnly?: boolean;
  }[];
  call(name: string, input: unknown): Promise<string>;
}

export interface AdapterRun {
  /** The adapter lost the original worker and can now only recover its answer. */
  readonly lookupOnly?: boolean;
  /**
   * Advertise canSteer on "accepted" only for turns this adapter can address
   * by ID. Use the same input encoding and access as the original request.
   * True means acknowledged, not completed. False means definitely refused;
   * reject on a lost receipt. The hub handles ordering, fallback and replay.
   */
  steer?(request: SteerRequest): Promise<boolean>;
  /** Ends in "finished", normally with status "canceled". */
  cancel(): Promise<void>;
  /** Rejects when the request is unknown or no longer open. */
  respond(approvalId: string, response: ApprovalResponse): Promise<void>;
}

export interface AgentAdapter {
  readonly id: string;
  readonly name: string;
  /** Default mention handle, without "@". */
  readonly handle: string;
  readonly capabilities: AgentCapabilities;

  /** Cheap enough to call on every page load. */
  status(): Promise<AdapterStatus>;
  /** What `RunRequest.model` can be. Without it, the agent uses its usual one. */
  models(): Promise<AgentModels>;
  listSessions(query: SessionQuery): Promise<SessionPage>;
  /** Rejects with `session_not_found` when there is no such session. */
  readSession(
    nativeSessionId: string,
    options: ReadSessionOptions,
  ): Promise<SessionHistory | null>;
  /**
   * The full path of a folder for a new session. Rejects when it is not there.
   * Without this, the agent only finds that out when it starts.
   */
  checkFolder?(path: string): Promise<string>;

  /**
   * Sends the prompt and reports what happens. Never throws: every outcome,
   * including a failure to start, arrives as exactly one "finished" event. When
   * another client is using the session, that is `session_busy`, and the prompt
   * must not have gone out. It is then sent again a little later.
   */
  startRun(
    request: RunRequest,
    listener: RunListener,
    tools?: RunTools,
  ): AdapterRun;
  /**
   * Reports how an earlier run ended, and follows it when it is still going.
   * A run that cannot be found is "interrupted". Must never send a prompt.
   */
  recoverRun(request: RecoverRequest, listener: RunListener): AdapterRun;

  /** Stops every process the adapter started. */
  close(): Promise<void>;
}

/** A failure with a reason the person reading the thread can act on. */
export class AdapterError extends Error {
  readonly code: RunErrorCode;

  constructor(code: RunErrorCode, message: string) {
    super(message);
    this.name = "AdapterError";
    this.code = code;
  }
}

/** The agent was told to stop, and nobody can say whether it has. */
export const stopUnconfirmed = (name: string): RunError => ({
  code: "stop_unconfirmed",
  message: `${name} did not confirm that it stopped. It may still be working, so check what it did before you ask again.`,
});

export function toRunError(err: unknown): RunError {
  if (err instanceof AdapterError) {
    return { code: err.code, message: err.message };
  }
  return {
    code: "agent_error",
    message: err instanceof Error ? err.message : String(err),
  };
}
