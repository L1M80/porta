import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  AccessLevel,
  AccessOption,
  AgentCapabilities,
  AgentModels,
} from "../../contract/index.js";
import { hasInName } from "../../name-search.js";
import { findCommand, type AgentCommand } from "../agent-process.js";
import { requireFolder } from "../folder.js";
import { limitImages } from "../turn-images.js";
import {
  AdapterError,
  type AdapterRun,
  type AdapterSession,
  type AdapterStatus,
  type AgentAdapter,
  type ReadSessionOptions,
  type RecoverRequest,
  type RunListener,
  type RunRequest,
  type SessionHistory,
  type SessionPage,
  type SessionQuery,
} from "../types.js";
import { readModels } from "./models.js";
import { readOpenSessions, type OpenSession } from "./open-sessions.js";
import { belongsTo, isPath, projectName } from "./projects.js";
import { RecoveredRun, type RecoveryTiming } from "./recovered-run.js";
import { ClaudeRun, type Launch, type RunTiming } from "./run.js";
import { TextSearch } from "./search.js";
import { MESSAGE_TOOL } from "./subagents.js";
import { Transcripts, type Summary, type Transcript } from "./transcripts.js";
import { lastRunAt, readTurns, type Turn } from "./turns.js";

/** The human's own default can allow more, so the mode is always given. */
const PERMISSION_MODES: Partial<Record<AccessLevel, string>> = {
  ask: "manual",
  edit: "acceptEdits",
  plan: "plan",
  auto: "auto",
};
/**
 * The modes as Claude Code shows them. It hides "Bypass permissions" until the
 * human turns that on in its settings, so Porta does not offer it either.
 */
const ACCESS_LEVELS: AccessOption[] = [
  {
    level: "ask",
    name: "Manual",
    description: "Asks before edits and most commands",
  },
  {
    level: "edit",
    name: "Accept edits",
    description: "Edits and deletes project files without asking",
  },
  {
    level: "plan",
    name: "Plan",
    description: "Explores and presents a plan before editing",
  },
  {
    level: "auto",
    name: "Auto",
    description: "Runs what it judges lower-risk, blocks the rest, rarely asks",
  },
];
/**
 * Tools that reach beyond the run, although Claude Code does not ask before it
 * uses them. They show its other sessions, make appointments that only a
 * process that stays can keep, move the session to a copy of the project, or
 * go on in the background and never let the turn end.
 */
const SWITCHED_OFF = [
  "ListAgents",
  "CronCreate",
  "CronDelete",
  "ScheduleWakeup",
  "EnterWorktree",
  "Monitor",
];
/**
 * Where a rule in the settings makes Claude Code ask Porta before it sends a
 * message. That is for its subagents, but can also be for its other sessions.
 * In the other modes, Claude Code can decide by itself, so it cannot send any.
 */
const ASKING_MODES = new Set(["manual", "acceptEdits"]);
const RUN_ARGS = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--permission-prompt-tool",
  "stdio",
];

export const settingsFor = (promptId: string, effort?: string): string =>
  `--settings=${JSON.stringify({
    // Nor may another session of the user write to this one.
    crossSessionInbound: "refuse",
    permissions: { ask: [MESSAGE_TOOL] },
    // A Porta that has lost the process knows it again by its arguments.
    env: {
      PORTA_PROMPT_ID: promptId,
      // A local settings.json can set this above --effort and the parent
      // environment. Override it only in the selected run's CLI settings.
      ...(effort ? { CLAUDE_CODE_EFFORT_LEVEL: effort } : {}),
    },
  })}`;
const MODEL_NAME = /^[A-Za-z0-9][\w.:/@[\]-]{0,199}$/;
/**
 * Porta may have been started from a session of Claude Code. A process that
 * inherits these variables would count as a part of that session.
 */
const SESSION_VARIABLE =
  /^(AI_AGENT|CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|(SESSION|CHILD|EFFORT|MESSAGING|SSE|REMOTE|HOST|STARTER).*))$/i;
/** Transcripts that are looked at together. */
const BATCH_SIZE = 16;
/** How many turns back a session is searched for a split, at least. */
const SPLIT_TURNS = 200;

export interface ClaudeCodeTiming extends RunTiming, RecoveryTiming {
  /** How long the result of `status()` is used again. */
  statusMs: number;
  /** When a search has to end. */
  searchMs: number;
  /** How long it may take to say which models it has. */
  modelsMs: number;
}

const DEFAULT_TIMING: ClaudeCodeTiming = {
  haltMs: 5_000,
  followUpMs: 5_000,
  pollMs: 1_000,
  statusMs: 30_000,
  searchMs: 3_000,
  modelsMs: 15_000,
};

interface ClaudeCodeAdapterOptions extends Partial<AgentCommand> {
  env?: NodeJS.ProcessEnv;
  /** Where Claude Code keeps its files. */
  configDir?: string;
  timing?: Partial<ClaudeCodeTiming>;
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly id = "claude-code";
  readonly name = "Claude Code";
  readonly handle = "claude";
  readonly capabilities: AgentCapabilities = {
    newSessions: true,
    searchContent: true,
    accessLevels: ACCESS_LEVELS,
  };

  private readonly command: string;
  private readonly args: string[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly configDir: string;
  private readonly timing: ClaudeCodeTiming;
  private readonly transcripts: Transcripts;
  private readonly runs = new Set<ClaudeRun | RecoveredRun>();
  private lastStatus:
    { at: number; status: Promise<AdapterStatus> } | undefined;

  constructor(options: ClaudeCodeAdapterOptions = {}) {
    const { command = "claude", args = [], env = process.env } = options;
    this.command = command;
    this.args = args;
    this.configDir =
      options.configDir || env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
    this.env = {
      ...Object.fromEntries(
        Object.entries(env).filter(([name]) => !SESSION_VARIABLE.test(name)),
      ),
      ...(options.configDir ? { CLAUDE_CONFIG_DIR: options.configDir } : {}),
      // Makes Claude Code say when it has nothing more to do.
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
      // A server in the background would never let the turn end.
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    };
    this.timing = { ...DEFAULT_TIMING, ...options.timing };
    this.transcripts = new Transcripts(this.configDir);
  }

  status(): Promise<AdapterStatus> {
    const { lastStatus } = this;
    const now = performance.now();
    if (lastStatus && now - lastStatus.at < this.timing.statusMs) {
      return lastStatus.status;
    }
    const status = this.checkCommand();
    this.lastStatus = { at: now, status };
    return status;
  }

  private async checkCommand(): Promise<AdapterStatus> {
    const file = findCommand(this.command, this.env);
    if (!file) {
      return {
        state: "unavailable",
        detail: `Porta could not find "${this.command}". Install Claude Code on this machine, run "claude" once to sign in, and restart Porta.`,
      };
    }
    try {
      // Node refuses to start these files without a shell.
      const shell = process.platform === "win32" && /\.(cmd|bat)$/i.test(file);
      const { stdout } = await promisify(execFile)(
        shell ? `"${file}"` : file,
        [...this.args, "--version"],
        { env: this.env, shell, timeout: 10_000, windowsHide: true },
      );
      return { state: "ready", version: /\d+(\.\d+)+\S*/.exec(stdout)?.[0] };
    } catch {
      return {
        state: "unavailable",
        detail: `Claude Code did not start. Run "${this.command} --version" in a terminal to see why.`,
      };
    }
  }

  models(): Promise<AgentModels> {
    const { command, args, env } = this;
    return readModels({ command, args, env }, this.timing.modelsMs);
  }

  // ── Sessions ──

  async listSessions({
    project,
    text,
    limit,
  }: SessionQuery): Promise<SessionPage> {
    // Claude Code stores the path without symbolic links.
    const wanted =
      project && isPath(project)
        ? await realpath(project).catch(() => project)
        : project;
    const words = text?.trim() ?? "";
    const search = new TextSearch(words, Date.now() + this.timing.searchMs);
    const [transcripts, open] = await Promise.all([
      this.transcripts.list(wanted),
      readOpenSessions(this.configDir),
    ]);

    const look = async (
      transcript: Transcript,
    ): Promise<AdapterSession | undefined> => {
      const summary = await this.transcripts.summarize(transcript);
      if (!summary?.isConversation) return undefined;
      if (wanted && !belongsTo(summary.cwd ?? "", wanted)) return undefined;
      const session = this.describe(transcript, summary, open);
      if (hasInName(session, words)) return session;
      const snippet = await search
        .findIn(transcript.path)
        .catch(() => undefined);
      return snippet === undefined ? undefined : { ...session, snippet };
    };

    const sessions: AdapterSession[] = [];
    for (let next = 0; next < transcripts.length; next += BATCH_SIZE) {
      if (sessions.length > limit) break;
      const batch = transcripts.slice(next, next + BATCH_SIZE);
      const found = await Promise.all(batch.map(look));
      sessions.push(...found.filter((session) => session !== undefined));
    }
    return {
      sessions: sessions.slice(0, limit),
      truncated: sessions.length > limit || search.isCutShort,
    };
  }

  async readSession(
    nativeSessionId: string,
    { limit, unlessRevision, withImages }: ReadSessionOptions,
  ): Promise<SessionHistory | null> {
    const { transcript, summary } = await this.find(nativeSessionId);
    const open = await readOpenSessions(this.configDir);
    const session = this.describe(transcript, summary, open);
    const revision = [
      transcript.size,
      transcript.mtimeMs,
      session.activity,
    ].join("-");
    if (revision === unlessRevision) return null;

    const known = (turns: Turn[]) => turns.filter(({ isBeside }) => !isBeside);
    // A split that is missed here leaves Claude without a turn, maybe its own.
    const wanted = Math.max(limit, SPLIT_TURNS);
    const found = await readTurns(
      transcript.path,
      (turns) => known(turns).length > wanted,
    );
    const newest = found.at(-1);
    if (newest?.status === "interrupted" && session.activity === "running") {
      newest.status = "running";
    }
    const truncated = known(found).length > limit;
    const oldest = truncated ? known(found).at(-limit) : found[0];
    const turns = found
      .slice(oldest && found.indexOf(oldest))
      .map(
        ({
          error: _error,
          writer: _writer,
          isLast: _isLast,
          isBeside: _isBeside,
          position: _position,
          ...turn
        }) => turn,
      );
    const beside = found.flatMap(({ id, isBeside }) => (isBeside ? id : []));
    return {
      session,
      turns: limitImages(turns, withImages),
      truncated,
      ...(session.activity === "running" ? { isInUse: true } : {}),
      ...(beside.length > 0 ? { beside } : {}),
      revision,
    };
  }

  private async find(
    sessionId: string,
  ): Promise<{ transcript: Transcript; summary: Summary }> {
    const transcript = await this.transcripts.find(sessionId);
    const summary =
      transcript && (await this.transcripts.summarize(transcript));
    if (!summary) {
      throw new AdapterError(
        "session_not_found",
        `Claude Code has no session ${sessionId} on this machine. It deletes old sessions after some time.`,
      );
    }
    return { transcript, summary };
  }

  private describe(
    { sessionId, mtimeMs }: Transcript,
    { title, cwd, createdAt }: Summary,
    openSessions: OpenSession[],
  ): AdapterSession {
    const activities = new Set(
      openSessions
        .filter((session) => session.sessionId === sessionId)
        .map(({ activity }) => activity),
    );
    return {
      nativeSessionId: sessionId,
      title,
      project: cwd ? { name: projectName(cwd), path: cwd } : undefined,
      createdAt,
      updatedAt: new Date(mtimeMs).toISOString(),
      activity: activities.has("running")
        ? "running"
        : activities.has("unknown")
          ? "unknown"
          : "idle",
    };
  }

  // ── Runs ──

  checkFolder(path: string): Promise<string> {
    return requireFolder(path);
  }

  startRun(request: RunRequest, listener: RunListener): AdapterRun {
    return this.track(
      new ClaudeRun(
        request,
        listener,
        (wanted) => this.prepare(wanted),
        this.timing,
      ),
    );
  }

  recoverRun(request: RecoverRequest, listener: RunListener): AdapterRun {
    return this.track(
      new RecoveredRun(
        request,
        listener,
        this.configDir,
        this.transcripts,
        this.timing,
      ),
    );
  }

  async close(): Promise<void> {
    await Promise.all([...this.runs].map((run) => run.close()));
  }

  private track<T extends ClaudeRun | RecoveredRun>(run: T): T {
    this.runs.add(run);
    void run.ended.then(() => this.runs.delete(run));
    return run;
  }

  /** Checks everything that can be known before the prompt is sent. */
  private async prepare(request: RunRequest): Promise<Launch> {
    const { nativeSessionId, promptId, model, access } = request;
    const mode = PERMISSION_MODES[access] ?? "manual";
    const switchedOff = ASKING_MODES.has(mode)
      ? SWITCHED_OFF
      : [MESSAGE_TOOL, ...SWITCHED_OFF];
    const args = [
      ...this.args,
      ...RUN_ARGS,
      `--disallowedTools=${switchedOff.join(",")}`,
      settingsFor(promptId, request.effort),
      "--permission-mode",
      mode,
    ];
    if (request.effort) args.push("--effort", request.effort);
    if (model) {
      if (!MODEL_NAME.test(model)) {
        throw new AdapterError(
          "agent_error",
          `"${model}" is not a model name. Choose another one.`,
        );
      }
      args.push("--model", model);
    }
    const launch = { command: this.command, env: this.env };
    if (!nativeSessionId) {
      const sessionId = randomUUID();
      const cwd = await requireFolder(request.cwd);
      args.push("--session-id", sessionId);
      return { ...launch, args, cwd, sessionId };
    }

    const { transcript, summary } = await this.find(nativeSessionId);
    const cwd = await requireFolder(summary.cwd ?? request.cwd);
    args.push("--resume", nativeSessionId);
    const windows = await this.windowsOf(nativeSessionId);
    const lastRun = await lastRunAt(transcript.path);
    // Said once, and again when the human has gone on in a window since the
    // last run, or has opened one.
    const isNews = windows.some(({ startedAt }) => startedAt >= lastRun);
    const notice =
      "This session is also open in another Claude Code window. Claude does not know these messages there. In Porta, it knows both sides. Resume the session in that window before you write there.";
    return {
      ...launch,
      args,
      cwd,
      sessionId: nativeSessionId,
      transcript: transcript.path,
      ...(isNews ? { notice } : {}),
    };
  }

  /** Where a human has it open as well. Fails while Claude Code works there. */
  private async windowsOf(nativeSessionId: string): Promise<OpenSession[]> {
    const open = (await readOpenSessions(this.configDir)).filter(
      ({ sessionId }) => sessionId === nativeSessionId,
    );
    if (open.some(({ activity }) => activity === "running")) {
      throw new AdapterError(
        "session_busy",
        "Claude Code is working on this session in another window.",
      );
    }
    return open.filter(({ isHeadless }) => !isHeadless);
  }
}
