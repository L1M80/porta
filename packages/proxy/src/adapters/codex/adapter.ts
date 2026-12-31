/** Connects Porta to Codex through its app server. */

import { homedir } from "node:os";
import { join } from "node:path";
import type {
  AccessOption,
  AgentCapabilities,
  AgentModels,
} from "../../contract/index.js";
import type { AgentCommand } from "../agent-process.js";
import { requireFolder } from "../folder.js";
import { withoutProxy } from "../mcp.js";
import {
  toRunError,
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
} from "../types.js";
import { CodexConnection, type ConnectionEvents } from "./connection.js";
import { LookupProcess } from "./lookup-process.js";
import type { Account, Model } from "./protocol.js";
import { CodexRun, type CodexServers, type Task } from "./run.js";
import { collect, listSessions, readSession } from "./sessions.js";

const TIMING = {
  /** How long the shared server may take to answer before Porta does without. */
  joinMs: 3_000,
  startMs: 30_000,
  /** How long the process for lookups waits for the next one. */
  idleMs: 60_000,
  statusMs: 30_000,
  /** How long Codex may take to stop a turn, and to let go of a session. */
  graceMs: 5_000,
  /** How often to look what another client does with a prompt. */
  lookMs: 1_000,
  /** After this long without news, Porta checks whether that client is there. */
  quietMs: 20_000,
  /**
   * How long another client may take to answer what Porta cannot show. Tools of
   * the desktop client can be slow, and refusing would make them fail.
   */
  answerMs: 60_000,
};

/**
 * The choices as Codex shows them. Its window leaves out the last one, and has
 * one more for humans who set rules of their own in config.toml.
 */
const ACCESS_LEVELS: AccessOption[] = [
  {
    level: "edit",
    name: "Ask for approval",
    description: "Always ask to edit external files and use the internet",
  },
  {
    level: "auto",
    name: "Approve for me",
    description: "Only ask for actions detected as potentially unsafe",
  },
  {
    level: "full",
    name: "Full access",
    description:
      "Unrestricted access to the internet and any file on your computer",
  },
  {
    level: "ask",
    name: "Read Only",
    description:
      "Read workspace files, with approval required for edits or internet access",
  },
];
/** Far more than Codex has. */
const MAX_MODELS = 200;

/** An agent sets these for the commands it runs, and Porta can be one of them. */
const OUTER_SESSION =
  /^(AI_AGENT$|CLAUDECODE$|CLAUDE_(PID$|EFFORT$|AGENT_SDK_|CODE_)|CODEX_(CI$|INTERNAL_|SANDBOX|SESSION_|THREAD_|TOOL_CALL_))/;

export interface CodexAdapterOptions extends Partial<AgentCommand> {
  env?: NodeJS.ProcessEnv;
  /** Where the server listens that the user's own Codex clients share. */
  controlSocket?: string;
  /** Tests shorten these. */
  timing?: Partial<typeof TIMING>;
}

export class CodexAdapter implements AgentAdapter {
  readonly id = "codex";
  readonly name = "Codex";
  readonly handle = "codex";
  readonly capabilities: AgentCapabilities = {
    newSessions: true,
    searchContent: true,
    accessLevels: ACCESS_LEVELS,
  };

  private readonly timing: typeof TIMING;
  private readonly lookup: LookupProcess;
  private readonly servers: CodexServers;
  private readonly runs = new Set<CodexRun>();
  /** Sessions whose other client may get prompts that are not the human's. */
  private readonly mayPassOn = new Set<string>();
  private checked: { at: number; status: Promise<AdapterStatus> } | undefined;

  constructor(options: CodexAdapterOptions = {}) {
    const { command = "codex", args } = options;
    const env = Object.fromEntries(
      Object.entries(options.env ?? process.env).filter(
        ([name]) => !OUTER_SESSION.test(name),
      ),
    );
    const controlSocket = options.controlSocket ?? defaultSocket(env);
    this.timing = { ...TIMING, ...options.timing };
    const { startMs, joinMs, idleMs } = this.timing;

    const start = (events: ConnectionEvents, withTools = false) =>
      CodexConnection.start(
        { command, args },
        withTools ? withoutProxy(env) : env,
        startMs,
        events,
      );
    const joinShared = (events: ConnectionEvents) =>
      CodexConnection.join(controlSocket, joinMs, events);
    this.lookup = new LookupProcess(start, idleMs);
    this.servers = {
      open: async (events, withTools) =>
        (await joinShared(events)) ?? start(events, withTools),
      joinShared,
      lookUp: (question) => this.lookup.ask(question),
    };
  }

  status(): Promise<AdapterStatus> {
    const now = performance.now();
    if (!this.checked || now - this.checked.at > this.timing.statusMs) {
      this.checked = { at: now, status: this.check() };
    }
    return this.checked.status;
  }

  async models(): Promise<AgentModels> {
    const [{ found }, { config }] = await this.lookup.ask((codex) =>
      Promise.all([
        collect<Model>(codex, "model/list", {}, MAX_MODELS),
        codex.request<{ config: { model: string | null } }>("config/read", {}),
      ]),
    );
    return {
      models: found.map(
        ({ model, displayName, description, supportedReasoningEfforts }) => ({
          id: model,
          name: displayName,
          description,
          ...(supportedReasoningEfforts?.length
            ? {
                efforts: supportedReasoningEfforts.map(
                  ({ reasoningEffort }) => ({ level: reasoningEffort }),
                ),
              }
            : {}),
        }),
      ),
      usual: config.model ?? found.find(({ isDefault }) => isDefault)?.model,
    };
  }

  listSessions(query: SessionQuery): Promise<SessionPage> {
    return this.lookup.ask((codex) => listSessions(codex, query));
  }

  readSession(
    nativeSessionId: string,
    options: ReadSessionOptions,
  ): Promise<SessionHistory | null> {
    return this.lookup.ask((codex) =>
      readSession(codex, nativeSessionId, options),
    );
  }

  checkFolder(path: string): Promise<string> {
    return requireFolder(path);
  }

  startRun(
    request: RunRequest,
    listener: RunListener,
    tools?: RunTools,
  ): AdapterRun {
    return this.run({ send: request, tools }, listener);
  }

  recoverRun(request: RecoverRequest, listener: RunListener): AdapterRun {
    return this.run({ lookUp: request }, listener);
  }

  async close(): Promise<void> {
    await Promise.all([
      this.lookup.close(),
      ...[...this.runs].map((run) => run.stop()),
    ]);
  }

  private run(task: Task, listener: RunListener): AdapterRun {
    const run = new CodexRun(
      task,
      (event) => {
        if (event.type === "finished") this.runs.delete(run);
        listener(event);
      },
      this.servers,
      this.timing,
      this.mayPassOn,
    );
    this.runs.add(run);
    return run;
  }

  private async check(): Promise<AdapterStatus> {
    try {
      return await this.lookup.ask(async (codex) => {
        const { version } = codex;
        if (await isSignedIn(codex)) return { state: "ready", version };
        // Codex finds out only at its start who has signed in.
        this.lookup.endSoon();
        const detail =
          'Codex is not signed in. Run "codex login" in a terminal on its machine.';
        return { state: "unavailable", version, detail };
      });
    } catch (err) {
      return { state: "unavailable", detail: toRunError(err).message };
    }
  }
}

async function isSignedIn(codex: CodexConnection): Promise<boolean> {
  try {
    const { account, requiresOpenaiAuth } = await codex.request<Account>(
      "account/read",
      {},
    );
    return account !== null || !requiresOpenaiAuth;
  } catch {
    return true; // An older Codex cannot tell.
  }
}

function defaultSocket(env: NodeJS.ProcessEnv): string {
  const codexHome = env.CODEX_HOME || join(env.HOME || homedir(), ".codex");
  return join(codexHome, "app-server-control", "app-server-control.sock");
}
