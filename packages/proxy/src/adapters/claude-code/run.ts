import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ApprovalResponse, RunError } from "../../contract/index.js";
import { AgentProcess, type AgentCommand } from "../agent-process.js";
import { MCP_SERVER, ToolServer, withoutProxy } from "../mcp.js";
import { RunEmitter } from "../run-emitter.js";
import { providerFailure } from "../provider-failure.js";
import {
  AdapterError,
  toRunError,
  type AdapterRun,
  type RunInput,
  type RunListener,
  type RunRequest,
  type RunResult,
  type RunTools,
  type SteerRequest,
} from "../types.js";
import { asRecord, asText, asTexts, type Json } from "./json.js";
import { LiveTurn } from "./live-turn.js";

/** How to start Claude Code for a request. */
export interface Launch extends AgentCommand {
  sessionId: string;
  /** The file with what the session has so far. A new one has none. */
  transcript?: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  notice?: string;
}

export interface RunTiming {
  /** How long an interrupted run may take to end. */
  haltMs: number;
  /** How long the end of background work may take to start another turn. */
  followUpMs: number;
}

interface Ending {
  status: "canceled" | "interrupted";
  error?: RunError;
}

/** One turn of Claude Code. Its process starts and ends with it. */
export class ClaudeRun implements AdapterRun {
  /** Resolves after "finished" was reported. */
  readonly ended: Promise<void>;
  private readonly emitter: RunEmitter;
  private live: { agent: AgentProcess; turn: LiveTurn } | undefined;
  private toolServer: ToolServer | undefined;
  /** How the run ends when someone stops it. */
  private halted: Ending | undefined;

  constructor(
    private readonly request: RunRequest,
    listener: RunListener,
    prepare: (request: RunRequest) => Promise<Launch>,
    private readonly timing: RunTiming,
    private readonly tools?: RunTools,
  ) {
    this.emitter = new RunEmitter(listener);
    this.ended = this.run(prepare).then(
      (result) => this.emitter.finish(result),
      (err: unknown) => this.emitter.fail(err),
    );
  }

  /** Missing until the process was started. */
  get sessionId(): string | undefined {
    return this.live?.turn.sessionId;
  }

  async steer(request: SteerRequest): Promise<boolean> {
    if (
      !this.live ||
      this.halted ||
      request.nativeTurnId !== this.request.promptId
    )
      return false;
    return this.live.turn.steer(request.promptId, contentOf(request));
  }

  async cancel(): Promise<void> {
    await this.halt({ status: "canceled" });
  }

  async close(): Promise<void> {
    const message = "Porta was stopped while Claude Code was working.";
    await this.halt({
      status: "interrupted",
      error: { code: "server_stopped", message },
    });
  }

  async respond(approvalId: string, response: ApprovalResponse): Promise<void> {
    if (!this.live || this.halted)
      throw new Error("This request is no longer open.");
    this.live.turn.respond(approvalId, response);
  }

  private async halt(ending: Ending): Promise<void> {
    this.halted ??= ending;
    // Work in the background ends only when the input is closed as well.
    this.live?.turn.interrupt();
    this.toolServer?.close();
    await this.live?.agent.stop(this.timing.haltMs);
    await this.ended;
  }

  private async run(
    prepare: (request: RunRequest) => Promise<Launch>,
  ): Promise<RunResult> {
    const launch = await prepare(this.request);
    let exitReason = "";
    if (this.tools)
      exitReason = await this.workWith(this.tools, launch).catch(() => "");
    // The run can do without the tools. Some organizations allow no servers but
    // their own, and Claude Code does not even start with another one.
    if (!this.emitter.promptAccepted) exitReason = await this.work(launch);
    if (this.halted && !this.live) return { ...this.halted, text: "" };
    return this.conclude(launch, exitReason);
  }

  /** The same as `work`, but lends the agent these tools meanwhile. */
  private async workWith(tools: RunTools, launch: Launch): Promise<string> {
    // Other users can see the arguments of a program, but not this folder.
    const folder = await mkdtemp(join(tmpdir(), "porta-mcp-"));
    try {
      this.toolServer = await ToolServer.start(tools, async (meta) => {
        const callId = asText(asRecord(meta)["claudecode/toolUseId"]);
        const isOwn = () => !!this.live?.turn.hasCalled(callId);
        // A call can arrive before the line that tells who makes it.
        for (let looks = 0; looks < 100 && !isOwn(); looks++) await delay(10);
        return isOwn();
      });
      const { url, headers } = this.toolServer;
      // Without `alwaysLoad`, the agent only sees the names of the tools.
      const server = { type: "http", url, headers, alwaysLoad: true };
      const config = { mcpServers: { [MCP_SERVER]: server } };
      const file = join(folder, "config.json");
      await writeFile(file, JSON.stringify(config), { mode: 0o600 });
      return await this.work({
        ...launch,
        args: [...(launch.args ?? []), `--mcp-config=${file}`],
        env: withoutProxy(launch.env),
      });
    } finally {
      this.toolServer?.close();
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Returns why the process has ended. */
  private async work(launch: Launch): Promise<string> {
    if (this.halted) return "";
    const { promptId } = this.request;
    return new Promise<string>((onExit) => {
      const agent = new AgentProcess({
        ...launch,
        onMessage: (line) => turn.receive(line),
        onExit,
      });
      const turn = new LiveTurn({
        launch,
        promptId,
        emitter: this.emitter,
        send: (line) => agent.send(line),
        onDone: () => void agent.stop(),
        followUpMs: this.timing.followUpMs,
      });
      this.live = { agent, turn };
      agent.send({
        type: "user",
        uuid: promptId,
        session_id: "",
        parent_tool_use_id: null,
        message: { role: "user", content: contentOf(this.request) },
      });
    });
  }

  private conclude(launch: Launch, exitReason: string): RunResult {
    const pending = this.live?.turn.awaitingUpdate;
    this.live?.turn.close(this.halted?.status ?? "interrupted");
    const text = this.emitter.draft.trimEnd();
    const notice = this.noticeFor(launch);
    const result = this.live?.turn.result;
    if (pending && result) {
      if (this.halted) return { ...this.halted, text, notice };
      return {
        status: "interrupted",
        text,
        notice,
        error: {
          code: "unfinished",
          message:
            "Claude Code stopped before confirming it began the update. Check its work before asking again.",
        },
      };
    }
    const answer = asText(result?.result).trimEnd();
    // It then also marks a good answer as an error.
    const unchecked = answer && uncheckedActions(result?.errors);
    if (result?.subtype === "success" && (!result.is_error || unchecked)) {
      const tooLate =
        this.halted && "The answer was complete before the agent was stopped.";
      return {
        status: "completed",
        // The result only has the last block of the text. A command that
        // Claude Code handles itself has no text apart from the result.
        text: text.endsWith(answer) ? text : answer,
        notice:
          [tooLate, unchecked, notice].filter(Boolean).join(" ") || undefined,
      };
    }
    if (this.halted) return { ...this.halted, text, notice };
    const problem = result ? explain(result) : this.explainExit(exitReason);
    const window = this.live?.turn.rejectedWindow;
    const error =
      result &&
      !(problem instanceof AdapterError) &&
      !uncheckedActions(result.errors)
        ? providerFailure(
            problem.message,
            window &&
              result.is_error === true &&
              result.api_error_status === 429
              ? true
              : undefined,
            window?.resetsAt,
          )
        : toRunError(problem);
    return { status: "failed", text, error, notice };
  }

  /** What the human has to know, however the run ended. */
  private noticeFor(launch: Launch): string | undefined {
    if (this.sessionId !== launch.sessionId)
      return "Claude Code started an empty session. It no longer knows what was said before.";
    // With the prompt in the session, the next run does not say it again.
    return this.emitter.promptAccepted ? launch.notice : undefined;
  }

  private explainExit(reason: string): Error {
    if (this.emitter.promptAccepted) {
      return new Error(`Claude Code stopped before it was done. ${reason}`);
    }
    // This is how it refuses arguments, which only older versions do.
    const advice = reason.startsWith("error: ")
      ? " Update Claude Code and try again."
      : "";
    return new Error(`Claude Code did not start. ${reason}${advice}`);
  }
}

/** Claude Code only attaches the files that the last block mentions. */
function contentOf({ context, images = [], prompt }: RunInput): Json[] {
  const inBlock = (text?: string) => (text ? [{ type: "text", text }] : []);
  return [
    ...inBlock(context),
    ...images.map(({ mimeType, data }) => ({
      type: "image",
      source: { type: "base64", media_type: mimeType, data },
    })),
    ...inBlock(prompt),
  ];
}

/** What it did not run in the mode "auto", because it could not check it. */
function uncheckedActions(errors: unknown): string | undefined {
  const mark = " [auto_mode_unchecked]";
  const found = asTexts(errors).find((error) => error.endsWith(mark));
  return found?.slice(0, -mark.length);
}

function explain({ result, errors }: Json): Error {
  // Diagnostics are written for the developers of Claude Code.
  const reasons = asTexts(errors).filter(
    (error) => !error.startsWith("[ede_diagnostic]"),
  );
  const reason =
    asText(result) ||
    uncheckedActions(errors) ||
    reasons.join(" ") ||
    "Claude Code failed without saying why.";
  return /\/login\b/.test(reason)
    ? new AdapterError(
        "agent_unavailable",
        'Claude Code is not signed in. Run "claude" in a terminal on its machine, sign in there, and try again.',
      )
    : new Error(reason);
}
