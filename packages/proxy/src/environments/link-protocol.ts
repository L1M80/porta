/**
 * What the two ends of a link say to each other.
 *
 * Another machine dials out to the server and offers its agents. Every message
 * is one JSON text frame. Both ends check all they receive, because either
 * machine can be compromised without the other.
 */

import { accessOptions } from "../access-options.js";
import type {
  AdapterSession,
  AdapterStatus,
  ReadSessionOptions,
  RecoverRequest,
  RunEvent,
  RunRequest,
  RunResult,
  RunTools,
  SessionHistory,
  SessionPage,
  SessionQuery,
  SessionTurn,
  SteerRequest,
} from "../adapters/types.js";
import type {
  AccessOption,
  AgentCapabilities,
  AgentInfo,
  AgentModel,
  AgentModels,
  ApprovalResponse,
  ProjectRef,
  RunError,
} from "../contract/index.js";
import {
  accessLevel,
  effortLevel,
  activityItem,
  approvalRequest,
  approvalResponse,
  attachment,
  runError,
  usage,
} from "../contract-parsers.js";
import {
  anything,
  count,
  flag,
  list,
  matching,
  nullable,
  object,
  oneOf,
  optional,
  reject,
  text,
  timestamp,
  variant,
  type Parsed,
  type Parser,
} from "../parse.js";

export const CONNECT_PATH = "/api/environments/connect";

/** Far more than a long session needs. */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

/** Marks a 401 as Porta's own. A gateway in front of Porta can send one too. */
export const TOKEN_CHALLENGE = 'Bearer realm="porta-environments"';

export const CLOSE_STOPPED = 1001;
/** Never sent. Reports a connection that ended without a word. */
export const CLOSE_LOST = 1006;
export const CLOSE_MALFORMED = 1008;
/** Something went wrong here while a message was handled. */
export const CLOSE_FAILED = 1011;
export const CLOSE_REPLACED = 4000;

// ── Agents and sessions ──

/** What a machine says about one of its agents before anybody asks it. */
export type OfferedAgent = Pick<
  AgentInfo,
  "adapterId" | "name" | "handle" | "capabilities"
> & { legacy?: boolean };

const agentName = matching(/^[a-z0-9][\w-]{0,63}$/i, "a short name");
const displayName = matching(/^.{1,100}$/u, "a name");
const shortText = matching(/^.{0,300}$/u, "a short text");

type WireCapabilities = Omit<AgentCapabilities, "accessLevels"> & {
  accessLevels: boolean | AccessOption[];
};
const levels = list(
  object<AccessOption>({
    level: accessLevel,
    name: displayName,
    description: shortText,
  }),
  10,
);

/** Limited in size, because the server stores it. */
const offers = list(
  object<
    Omit<OfferedAgent, "capabilities" | "legacy"> & {
      capabilities: WireCapabilities;
    }
  >({
    adapterId: agentName,
    name: displayName,
    handle: agentName,
    capabilities: object<WireCapabilities>({
      newSessions: flag,
      searchContent: flag,
      accessLevels: (value, path) =>
        typeof value === "boolean" ? value : levels(value, path),
    }),
  }),
  50,
);

/** Both a saved registration and a live greeting can predate the model list. */
export const offeredAgents: Parser<OfferedAgent[]> = (value, path) =>
  offers(value, path).map(({ capabilities, ...agent }) => ({
    ...agent,
    ...(typeof capabilities.accessLevels === "boolean" ? { legacy: true } : {}),
    capabilities: {
      ...capabilities,
      accessLevels: accessOptions(capabilities.accessLevels),
    },
  }));

const adapterStatus: Parser<AdapterStatus> = object({
  state: oneOf<AdapterStatus["state"]>({ ready: true, unavailable: true }),
  detail: optional(text),
  version: optional(text),
});

const agentModels: Parser<AgentModels> = object({
  models: list(
    object<AgentModel>({
      id: text,
      name: text,
      description: optional(text),
      efforts: optional(
        list(
          object({
            level: effortLevel,
            name: optional(text),
            model: optional(text),
          }),
        ),
      ),
    }),
  ),
  usual: optional(text),
});

const adapterSession: Parser<AdapterSession> = object({
  nativeSessionId: text,
  title: text,
  project: optional(object<ProjectRef>({ name: text, path: optional(text) })),
  createdAt: optional(timestamp),
  updatedAt: timestamp,
  activity: oneOf<AdapterSession["activity"]>({
    idle: true,
    running: true,
    unknown: true,
  }),
  snippet: optional(text),
});

const sessionPage: Parser<SessionPage> = object({
  sessions: list(adapterSession),
  truncated: flag,
});

const sessionTurn: Parser<SessionTurn> = object({
  id: text,
  status: oneOf<SessionTurn["status"]>({
    completed: true,
    running: true,
    interrupted: true,
    failed: true,
  }),
  startedAt: optional(timestamp),
  prompt: text,
  images: optional(list(attachment)),
  missingImages: optional(count),
  promptId: optional(text),
  answer: text,
});

const sessionHistory: Parser<SessionHistory> = object({
  session: adapterSession,
  turns: list(sessionTurn),
  truncated: flag,
  isInUse: optional(flag),
  beside: optional(list(text)),
  revision: text,
});

// ── Calls ──

const runInput = {
  context: optional(text),
  prompt: text,
  images: optional(list(attachment)),
  promptId: text,
};

const noResult: Parser<void> = () => undefined;

/** What the server can ask a machine, and what it expects in return. */
export const linkCalls = {
  status: { params: object<object>({}), result: adapterStatus },
  models: { params: object<object>({}), result: agentModels },
  listSessions: {
    params: object<SessionQuery>({
      project: optional(text),
      text: optional(text),
      limit: count,
    }),
    result: sessionPage,
  },
  readSession: {
    params: object<ReadSessionOptions & { nativeSessionId: string }>({
      steerKeys: optional(list(text)),
      nativeSessionId: text,
      limit: count,
      unlessRevision: optional(text),
      withImages: optional(flag),
    }),
    result: nullable(sessionHistory),
  },
  cancelRun: {
    params: object<{ runId: string }>({ runId: text }),
    result: noResult,
  },
  steer: {
    params: object<SteerRequest & { runId: string }>({
      runId: text,
      nativeTurnId: text,
      ...runInput,
    }),
    result: flag,
  },
  respond: {
    params: object<{
      runId: string;
      approvalId: string;
      response: ApprovalResponse;
    }>({
      runId: text,
      approvalId: text,
      response: approvalResponse,
    }),
    result: noResult,
  },
};

export type LinkMethod = keyof typeof linkCalls;
export type CallParams<M extends LinkMethod> = Parsed<
  (typeof linkCalls)[M]["params"]
>;
export type CallResult<M extends LinkMethod> = Parsed<
  (typeof linkCalls)[M]["result"]
>;

// ── Runs ──

const runResult: Parser<RunResult> = object({
  status: oneOf<RunResult["status"]>({
    completed: true,
    failed: true,
    canceled: true,
    interrupted: true,
  }),
  text,
  error: optional(runError),
  notice: optional(text),
});

const runEvent = variant<"type", RunEvent>("type", {
  session: object({
    nativeSessionId: text,
    cwd: optional(text),
    provisional: optional(flag),
  }),
  hint: object({ text }),
  accepted: object({ nativeTurnId: text, canSteer: optional(flag) }),
  steer_started: object({ promptId: text }),
  draft: object({ offset: count, text }),
  activity: object({ id: text, item: activityItem }),
  approval: object({ request: approvalRequest }),
  approval_closed: object({
    approvalId: text,
    response: optional(approvalResponse),
  }),
  usage: object({ usage }),
  finished: object({ result: runResult }),
});

export const parseRunEvent = (value: unknown): RunEvent =>
  runEvent(value, "event");

const runRequest: Parser<RunRequest> = object({
  runId: text,
  nativeSessionId: optional(text),
  cwd: optional(text),
  ...runInput,
  access: accessLevel,
  unasked: optional(flag),
  finalOnly: optional(flag),
  optional: optional(flag),
  model: optional(text),
  effort: optional(effortLevel),
});

const jsonObject: Parser<Record<string, unknown>> = (value, path) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : reject(path, "an object");

const toolDefinitions: Parser<RunTools["definitions"]> = list(
  object<RunTools["definitions"][number]>({
    // Strict, because it can become part of a command line on the machine.
    name: agentName,
    description: text,
    inputSchema: jsonObject,
    readOnly: optional(flag),
  }),
);

/**
 * A run can do without tools. If bad ones ended the connection, the same order
 * would do so again after every reconnect.
 */
const readableTools: Parser<RunTools["definitions"] | undefined> = (
  value,
  path,
) => {
  try {
    return optional(toolDefinitions)(value, path);
  } catch (err) {
    console.warn(
      `[environments] A run gets no tools. ${(err as Error).message}.`,
    );
    return undefined;
  }
};

const recoverRequest: Parser<RecoverRequest> = object({
  steerKeys: optional(list(text)),
  runId: text,
  nativeSessionId: optional(text),
  nativeTurnId: optional(text),
  promptId: text,
});

// ── Messages ──

/** The machine's first message. */
export interface Hello {
  type: "hello";
  version: number;
  /**
   * New each time the program starts. The same value as before means that a run
   * this machine does not know never reached it.
   */
  instanceId: string;
  agents: OfferedAgent[];
}

/** The server's answer to it. */
interface Welcome {
  type: "welcome";
  version: number;
}

export type HostMessage =
  | { type: "result"; id: number; value?: unknown }
  | { type: "error"; id: number; error: RunError }
  /** Checked apart from the message, so a bad event harms only its own run. */
  | { type: "event"; runId: string; event?: unknown }
  /** The agent uses a tool of its run. The ID has nothing to do with "call". */
  | { type: "tool"; id: number; runId: string; name: string; input?: unknown };

/**
 * Hands a run to the machine. Sent again after a reconnect: a machine that knows
 * the run repeats where it stands instead of starting anything. "recover" never
 * starts anything.
 */
export type RunOrder =
  | {
      type: "start";
      agent: string;
      request: RunRequest;
      /** What the agent can ask the server for. An older machine ignores it. */
      tools?: RunTools["definitions"];
    }
  | { type: "recover"; agent: string; request: RecoverRequest };

export type ServerMessage =
  | {
      type: "call";
      id: number;
      agent: string;
      method: LinkMethod;
      params?: unknown;
    }
  | RunOrder
  /** Answers "tool". After an error, the text says what went wrong. */
  | { type: "tool_result"; id: number; text: string; isError?: boolean }
  /** The server has the result, so the machine can forget the run. */
  | { type: "confirm"; runId: string };

export type LinkMessage = Hello | Welcome | HostMessage | ServerMessage;

const hostMessage = variant<"type", HostMessage>("type", {
  result: object({ id: count, value: anything }),
  error: object({ id: count, error: runError }),
  event: object({ runId: text, event: anything }),
  tool: object({ id: count, runId: text, name: text, input: anything }),
});

const serverMessage = variant<"type", ServerMessage>("type", {
  call: object({
    id: count,
    agent: text,
    method: oneOf<LinkMethod>({
      status: true,
      models: true,
      listSessions: true,
      readSession: true,
      cancelRun: true,
      steer: true,
      respond: true,
    }),
    params: anything,
  }),
  start: object({
    agent: text,
    request: runRequest,
    tools: readableTools,
  }),
  recover: object({ agent: text, request: recoverRequest }),
  tool_result: object({ id: count, text, isError: optional(flag) }),
  confirm: object({ runId: text }),
});

export const parseHostMessage = (value: unknown): HostMessage =>
  hostMessage(value, "message");

export const parseServerMessage = (value: unknown): ServerMessage =>
  serverMessage(value, "message");

const greeting = object<Welcome>({
  type: oneOf<"welcome">({ welcome: true }),
  version: count,
});

const hello = object<Hello>({
  type: oneOf<"hello">({ hello: true }),
  version: count,
  instanceId: agentName,
  agents: offeredAgents,
});

export const parseHello = (value: unknown): Hello => hello(value, "hello");
export const parseWelcome = (value: unknown): Welcome =>
  greeting(value, "welcome");

/**
 * The contract version of the other end. Read before anything else, because the
 * rest of a greeting may look different in another version.
 */
export const parseVersion = (value: unknown): number =>
  object<{ version: number }>({ version: count })(value, "greeting").version;
