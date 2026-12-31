/** A machine with fake Codex processes that all work on the same sessions. */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, vi } from "vitest";
import type { Attachment } from "../../../contract/index.js";
import { RunRecorder } from "../../../testing/adapter-contract.js";
import type { AgentBehavior } from "../../../testing/behavior.js";
import type {
  AgentAdapter,
  RecoverRequest,
  RunRequest,
  RunTools,
} from "../../types.js";
import { CodexAdapter, type CodexAdapterOptions } from "../adapter.js";
import { CodexConnection } from "../connection.js";
import type { Notification, ServerRequest } from "../protocol.js";

const PROGRAM = fileURLToPath(
  new URL("../../../testing/fake-codex.mjs", import.meta.url),
);

/** Steps that fake-codex.mjs knows. */
export type Script = {
  kind: "script";
  steps: object[];
  /** Codex notes the prompt only after a client has sent this. */
  prepareUntil?: string;
  /** How long it stays in the queue of the session after that has begun. */
  staysQueuedMs?: number;
};

export const reply = (text: string): AgentBehavior => ({ kind: "reply", text });
export const script = (...steps: object[]): Script => ({
  kind: "script",
  steps,
});
export const askTo = (command: string, params: object = {}) => ({
  ask: {
    method: "item/commandExecution/requestApproval",
    params: { command, ...params },
  },
  yes: [{ say: "I ran it." }],
  no: [{ say: "I did not run it." }],
});
export const command = (text: string) => ({
  type: "commandExecution",
  command: text,
  cwd: "/work/porta",
  status: "completed",
  aggregatedOutput: "ok",
  exitCode: 0,
});

export const until = <T>(check: () => T) =>
  vi.waitFor(check, { timeout: 5_000, interval: 10 });

/** A message of a client. An answer to a request has no method. */
export interface Sent {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number };
}

interface LogEntry {
  pid: number;
  started?: { shared: boolean; env: string[] };
  message?: Sent;
  /** A prompt that Codex took out of a queue, to answer it. */
  taken?: string;
  /** Without a result when Codex does not have this tool. */
  tool?: { name: string; result?: ToolResult };
}

/** What an MCP server answered. */
export interface ToolResult {
  content?: { text: string }[];
  isError?: boolean;
}

export class FakeCodex {
  readonly folder = realpathSync(mkdtempSync(join(tmpdir(), "codex-")));
  readonly cwd = join(this.folder, "demo");
  /** Short, because macOS allows about 100 characters. */
  readonly controlSocket = join(this.folder, "s");
  readonly command = { command: process.execPath, args: [PROGRAM] };
  readonly env = { ...process.env, FAKE_CODEX_DIR: this.folder };
  private queued = 0;
  private readonly closing: (() => unknown)[] = [];

  constructor() {
    mkdirSync(this.cwd);
    mkdirSync(join(this.folder, "next"));
  }

  adapter(options: CodexAdapterOptions = {}): CodexAdapter {
    const { command, env, controlSocket } = this;
    const adapter = new CodexAdapter({
      ...command,
      env,
      controlSocket,
      ...options,
    });
    this.closing.push(() => adapter.close());
    return adapter;
  }

  /** What Codex does with the next prompt that nothing was queued for yet. */
  next(behavior: AgentBehavior | Script): void {
    const name = `${String(this.queued++).padStart(4, "0")}.json`;
    writeFileSync(join(this.folder, "next", name), JSON.stringify(behavior));
  }

  /** Runs one prompt to its end. */
  async complete(
    adapter: AgentAdapter,
    behavior: AgentBehavior | Script,
    overrides: Partial<RunRequest> = {},
  ) {
    this.next(behavior);
    const { recorder, request } = start(adapter, this, overrides);
    const result = await recorder.result();
    return {
      result,
      recorder,
      promptId: request.promptId,
      sessionId: recorder.of("session")[0].nativeSessionId,
      turnId: recorder.of("accepted")[0].nativeTurnId,
    };
  }

  /** The user's settings, as far as Codex tells them. */
  configure(settings: { model?: string }): void {
    writeFileSync(join(this.folder, "config.json"), JSON.stringify(settings));
  }

  /** Makes it an older version, which lacks the methods that begin like this. */
  forget(...methods: string[]): void {
    writeFileSync(join(this.folder, "unknown.json"), JSON.stringify(methods));
  }

  /** What Codex says about its account. Older versions do not know this. */
  answerAccount(answer: object | undefined): void {
    const text = answer ? JSON.stringify(answer) : "";
    writeFileSync(join(this.folder, "account.json"), text);
  }

  /** The server that the user's own Codex clients share. */
  async serve(): Promise<{ kill(): void }> {
    const { command, args } = this.command;
    const address = `unix://${this.controlSocket}`;
    const server = spawn(
      command,
      [...args, "app-server", "--listen", address],
      {
        env: this.env,
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    this.closing.push(() => server.kill("SIGKILL"));
    await once(server.stdout, "data");
    return { kill: () => server.kill("SIGKILL") };
  }

  /** Another Codex client, such as the desktop app. */
  async client({ shared = false } = {}) {
    const received: (Notification | ServerRequest)[] = [];
    const events = {
      onMessage: (message: Notification | ServerRequest) =>
        received.push(message),
    };
    const connection = shared
      ? await CodexConnection.join(this.controlSocket, 5_000, events)
      : await CodexConnection.start(this.command, this.env, 5_000, events);
    if (!connection) throw new Error("There is no shared server.");
    this.closing.push(() => connection.close());
    return { connection, received };
  }

  /** Another Codex window, with a session that it keeps open. */
  async window(threadId: string) {
    const { connection, received } = await this.client();
    const { pid } = this.started().at(-1)!;
    await connection.request("thread/resume", { threadId });
    const ask = async (text: string) => {
      const input = [{ type: "text", text }];
      const params = { threadId, input };
      type Started = { turn: { id: string } };
      const { turn } = await connection.request<Started>("turn/start", params);
      return turn.id;
    };
    return {
      ask,
      /** Asks something that Codex cannot finish, and stops it. */
      stop: async () => {
        const turnId = await ask("Something long");
        // Codex refuses this until the turn has begun.
        await until(() =>
          connection.request("turn/interrupt", { threadId, turnId }),
        );
        await until(() =>
          expect(received.map(({ method }) => method)).toContain(
            "turn/completed",
          ),
        );
      },
      /** Lets a step go on that waits for this message. */
      send: (method: string) =>
        void connection.request(method, {}).catch(() => {}),
      close: () => connection.close(),
      kill: async () => {
        process.kill(pid, "SIGKILL");
        await until(() => expect(this.running()).not.toContain(pid));
      },
    };
  }

  /** Texts of the messages that wait in a session. */
  queue(sessionId: string): string[] {
    const queue = join(this.folder, "queues", sessionId);
    const names = existsSync(queue) ? readdirSync(queue).sort() : [];
    return names.map((name) => {
      const { input } = JSON.parse(readFileSync(join(queue, name), "utf8"));
      return input.flatMap(({ text }: { text?: string }) => text ?? []).join();
    });
  }

  /** Changes a session that no process has open. */
  edit(
    sessionId: string,
    changes: object | ((session: { turns: object[] }) => object),
  ): void {
    const file = join(this.folder, "sessions", `${sessionId}.jsonl`);
    const session = JSON.parse(readFileSync(file, "utf8").split("\n").at(-2)!);
    const changed = typeof changes === "function" ? changes(session) : changes;
    appendFileSync(file, `${JSON.stringify({ ...session, ...changed })}\n`);
  }

  /** Everything that clients sent, in order. */
  sent(method?: string): Sent[] {
    return this.log()
      .flatMap(({ message }) => message ?? [])
      .filter((message) => !method || message.method === method);
  }

  /** The prompts that Codex took out of queues. */
  taken(): string[] {
    return this.log().flatMap(({ taken }) => taken ?? []);
  }

  toolResults(): (ToolResult | undefined)[] {
    return this.log().flatMap(({ tool }) => (tool ? [tool.result] : []));
  }

  prompts(): string[] {
    return this.inputs().map((input) =>
      input.flatMap(({ text }) => text ?? []).join("\n\n"),
    );
  }

  /** Codex takes a picture as an address, which can contain the data. */
  images(): Attachment[] {
    return this.inputs()
      .flat()
      .flatMap(({ type, url = "" }) => {
        if (type !== "image") return [];
        const [, mimeType, data] = /^data:([^;]+);base64,(.+)$/.exec(url)!;
        return [{ mimeType, data }];
      });
  }

  private inputs(): { type: string; text?: string; url?: string }[][] {
    return this.sent("turn/start").map(({ params }) => params?.input as []);
  }

  started(): { pid: number; shared: boolean; env: string[] }[] {
    return this.log().flatMap(({ pid, started }) =>
      started ? { pid, ...started } : [],
    );
  }

  running(): number[] {
    return this.started()
      .map(({ pid }) => pid)
      .filter((pid) => {
        try {
          return process.kill(pid, 0);
        } catch {
          return false;
        }
      });
  }

  async dispose(): Promise<void> {
    await Promise.all(this.closing.map((close) => close()));
    rmSync(this.folder, { recursive: true, force: true, maxRetries: 5 });
  }

  private log(): LogEntry[] {
    const file = join(this.folder, "log.jsonl");
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, "utf8").split("\n").slice(0, -1);
    return lines.map((line) => JSON.parse(line));
  }
}

export function start(
  adapter: Pick<AgentAdapter, "startRun">,
  codex: FakeCodex,
  overrides: Partial<RunRequest> = {},
  tools?: RunTools,
) {
  const recorder = new RunRecorder();
  const request: RunRequest = {
    runId: `run_${randomUUID()}`,
    cwd: codex.cwd,
    prompt: "Review the design",
    promptId: randomUUID(),
    access: "ask",
    ...overrides,
  };
  return {
    run: adapter.startRun(request, recorder.listener, tools),
    recorder,
    request,
  };
}

export function recover(
  adapter: AgentAdapter,
  request: Omit<RecoverRequest, "runId">,
) {
  const recorder = new RunRecorder();
  const run = adapter.recoverRun(
    { runId: "run_1", ...request },
    recorder.listener,
  );
  return { run, recorder };
}
