import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Attachment } from "../../../contract/index.js";
import type { AgentBehavior } from "../../../testing/behavior.js";
import {
  ClaudeCodeAdapter,
  settingsFor,
  type ClaudeCodeTiming,
} from "../adapter.js";

const FAKE = fileURLToPath(
  new URL("../../../testing/fake-claude.mjs", import.meta.url),
);

type LogEntry =
  | { kind: "start"; args: string[]; cwd: string; env: string[] }
  | { kind: "prompt"; text: string }
  | { kind: "steer"; priority: string; origin?: { kind: string } }
  | { kind: "image"; image: Attachment }
  | { kind: "attached"; path: string }
  | { kind: "tool"; tool: string; result: ToolResult }
  | { kind: "answer"; response: Record<string, unknown> };

/** What an MCP server answered. */
export interface ToolResult {
  content: { text: string }[];
  isError?: boolean;
}

export interface ClaudeHarnessOptions {
  /** Added to the environment of Porta. */
  env?: Record<string, string>;
  timing?: Partial<ClaudeCodeTiming>;
}

/** Porta and the fake Claude Code, with a folder of their own. */
export class ClaudeHarness {
  readonly configDir: string;
  readonly cwd: string;
  adapter: ClaudeCodeAdapter;
  private readonly root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "porta-claude-")),
  );
  private readonly fakeDir = join(this.root, "fake");
  /** Programs that do not belong to this adapter. */
  private readonly others: ChildProcess[] = [];
  private queued = 0;

  constructor(private readonly options: ClaudeHarnessOptions = {}) {
    this.configDir = join(this.root, "config");
    this.cwd = join(this.root, "sample-project");
    mkdirSync(this.cwd);
    mkdirSync(join(this.fakeDir, "behaviors"), { recursive: true });
    this.adapter = this.createAdapter();
  }

  private createAdapter(): ClaudeCodeAdapter {
    return new ClaudeCodeAdapter({
      command: process.execPath,
      args: [FAKE],
      configDir: this.configDir,
      env: {
        ...process.env,
        ...this.options.env,
        FAKE_CLAUDE_DIR: this.fakeDir,
      },
      timing: { pollMs: 50, ...this.options.timing },
    });
  }

  /** Starts the agent without Porta, as a killed Porta would leave it. */
  startOrphan(session: string[], promptId: string): ChildProcess {
    const args = [settingsFor(promptId), ...session];
    return this.startAgent(args, promptId, "Review the design");
  }

  /** Starts the agent as a script of the user does, which can take a while. */
  startScript(sessionId: string, prompt?: string): ChildProcess {
    return this.startAgent(["--resume", sessionId], randomUUID(), prompt);
  }

  /** Any program, until the test is over. */
  startProgram(source: string, ...args: string[]): ChildProcess {
    const child = spawn(process.execPath, ["-e", source, "--", ...args], {
      stdio: "ignore",
    });
    this.others.push(child);
    return child;
  }

  private startAgent(
    args: string[],
    promptId: string,
    prompt?: string,
  ): ChildProcess {
    const common =
      "-p --input-format stream-json --verbose --permission-mode manual";
    const child = spawn(
      process.execPath,
      [FAKE, ...common.split(" "), ...args],
      {
        cwd: this.cwd,
        env: {
          ...process.env,
          CLAUDE_CONFIG_DIR: this.configDir,
          FAKE_CLAUDE_DIR: this.fakeDir,
        },
        stdio: ["pipe", "ignore", "inherit"],
      },
    );
    this.others.push(child);
    if (prompt === undefined) return child;
    const message = { role: "user", content: [{ type: "text", text: prompt }] };
    child.stdin!.end(
      `${JSON.stringify({ type: "user", uuid: promptId, message })}\n`,
    );
    return child;
  }

  next(
    behavior:
      AgentBehavior | { kind: "steps"; steps: Record<string, unknown>[] },
  ): void {
    const name = `${String(++this.queued).padStart(4, "0")}.json`;
    writeFileSync(
      join(this.fakeDir, "behaviors", name),
      JSON.stringify(behavior),
    );
  }

  prompts(): string[] {
    return this.logged("prompt").map(({ text }) => text);
  }

  updates() {
    return this.logged("steer");
  }

  images(): Attachment[] {
    return this.logged("image").map(({ image }) => image);
  }

  /** Files that Claude Code read because a prompt mentions them. */
  attached(): string[] {
    return this.logged("attached").map(({ path }) => path);
  }

  toolResults(): ToolResult[] {
    return this.logged("tool").map(({ result }) => result);
  }

  starts(): Extract<LogEntry, { kind: "start" }>[] {
    return this.logged("start");
  }

  /** What Porta answered to requests of the agent. */
  answers(): Record<string, unknown>[] {
    return this.logged("answer").map(({ response }) => response);
  }

  /** The file in which Claude Code keeps a session. */
  transcriptOf(
    sessionId: string,
    folder = this.cwd.replace(/[^a-zA-Z0-9]/g, "-"),
  ): string {
    return join(this.configDir, "projects", folder, `${sessionId}.jsonl`);
  }

  /** Writes a session as if it was made in the terminal. */
  writeTranscript(
    sessionId: string,
    entries: Record<string, unknown>[],
    {
      folder,
      modified = new Date(),
    }: { folder?: string; modified?: Date } = {},
  ): string {
    const file = this.transcriptOf(sessionId, folder);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
    );
    utimesSync(file, modified, modified);
    return file;
  }

  /** What is in the file of a session so far. */
  readTranscript(sessionId: string): Record<string, unknown>[] {
    return readFileSync(this.transcriptOf(sessionId), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  /** As a window does, which goes on with the session at the same time. */
  addToTranscript(sessionId: string, entry: Record<string, unknown>): void {
    appendFileSync(this.transcriptOf(sessionId), `${JSON.stringify(entry)}\n`);
  }

  /** Adds an entry to Claude Code's list of open sessions. */
  openWindow(
    entry: { sessionId: string; pid?: number } & Record<string, unknown>,
  ): void {
    const { pid = process.pid } = entry;
    mkdirSync(join(this.configDir, "sessions"), { recursive: true });
    writeFileSync(
      this.registryFile(pid),
      JSON.stringify({
        pid,
        entrypoint: "cli",
        startedAt: Date.now(),
        ...entry,
      }),
    );
  }

  /** Leaves the entry half written for a while, as Claude Code does. */
  rewriteWindow(lengths: number[], everyMs: number): void {
    const file = this.registryFile(process.pid);
    const text = readFileSync(file, "utf8");
    const write = ([length, ...rest]: number[]) => {
      writeFileSync(file, text.slice(0, length));
      if (length !== undefined) setTimeout(write, everyMs, rest);
    };
    write(lengths);
  }

  /** What a crash of the machine can leave. */
  breakWindow(modified: Date): void {
    const file = this.registryFile(process.pid);
    writeFileSync(file, "");
    utimesSync(file, modified, modified);
  }

  closeWindow(pid = process.pid): void {
    rmSync(this.registryFile(pid));
  }

  private registryFile(pid: number): string {
    return join(this.configDir, "sessions", `${pid}.json`);
  }

  async restart(): Promise<ClaudeCodeAdapter> {
    await this.adapter.close();
    this.adapter = this.createAdapter();
    return this.adapter;
  }

  async dispose(): Promise<void> {
    await this.adapter.close();
    await Promise.all(this.others.map(end));
    rmSync(this.root, { recursive: true, force: true, maxRetries: 5 });
  }

  private logged<K extends LogEntry["kind"]>(
    kind: K,
  ): Extract<LogEntry, { kind: K }>[] {
    const file = join(this.fakeDir, "log.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as LogEntry)
      .filter(
        (entry): entry is Extract<LogEntry, { kind: K }> => entry.kind === kind,
      );
  }
}

/** On Windows, a program keeps hold of its folder until it has ended. */
async function end(program: ChildProcess): Promise<void> {
  if (program.exitCode !== null || program.signalCode !== null) return;
  const ended = once(program, "exit");
  program.kill("SIGKILL");
  await ended;
}
