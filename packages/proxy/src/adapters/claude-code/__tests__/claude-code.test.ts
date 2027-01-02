import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityItem, ApprovalRequest } from "../../../contract/index.js";
import { hasAliveSignal } from "../../../platform/shared.js";
import { RunRecorder } from "../../../testing/adapter-contract.js";
import { commandLineOf } from "../../agent-process.js";
import {
  stopUnconfirmed,
  type AdapterRun,
  type RunRequest,
} from "../../types.js";
import { ClaudeCodeAdapter } from "../adapter.js";
import { ClaudeHarness, type ClaudeHarnessOptions } from "./harness.js";

let claude: ClaudeHarness;

const setUp = async (options?: ClaudeHarnessOptions) => {
  await claude?.dispose();
  claude = new ClaudeHarness(options);
};

beforeEach(() => setUp());
afterEach(() => claude.dispose());

function start(overrides: Partial<RunRequest> = {}): {
  run: AdapterRun;
  recorder: RunRecorder;
} {
  const recorder = new RunRecorder();
  const run = claude.adapter.startRun(
    {
      runId: `run_${randomUUID()}`,
      cwd: claude.cwd,
      prompt: "Review the design",
      promptId: randomUUID(),
      access: "ask",
      ...overrides,
    },
    recorder.listener,
  );
  return { run, recorder };
}

it("adds a live correction to the same process, confirmed by its command UUID", async () => {
  claude.next({ kind: "steps", steps: [{ wait: 300 }, { say: "Updated." }] });
  const { recorder, run } = start();
  const { nativeTurnId, canSteer } = await recorder.until(
    () => recorder.of("accepted")[0],
  );
  expect(canSteer).toBe(true);
  const update = { nativeTurnId, promptId: randomUUID(), prompt: "Add tests." };
  expect(await run.steer!({ ...update, nativeTurnId: "stale" })).toBe(false);
  expect(await run.steer!(update)).toBe(true);
  expect(await recorder.result()).toMatchObject({
    status: "completed",
    text: "Updated.",
  });
  expect(claude.prompts()).toEqual(["Review the design", "Add tests."]);
  expect(claude.updates()).toEqual([
    { kind: "steer", priority: "now", origin: { kind: "human" } },
  ]);
  expect(recorder.of("steer_started")).toEqual([
    { type: "steer_started", promptId: update.promptId },
  ]);
  expect(await run.steer!(update)).toBe(false);
});

it.each(["later", "never"])(
  "does not publish a stale success when a queued update begins %s",
  async (when) => {
    await setUp({
      env: { FAKE_CLAUDE_UPDATE: when },
      timing: { followUpMs: 100 },
    });
    claude.next({
      kind: "steps",
      steps: [{ wait: 200 }, { say: "Old. @codex please check." }],
    });
    claude.next({ kind: "steps", steps: [{ say: "Corrected." }] });
    const { recorder, run } = start();
    const { nativeTurnId } = await recorder.until(
      () => recorder.of("accepted")[0],
    );
    expect(
      await run.steer!({
        nativeTurnId,
        promptId: randomUUID(),
        prompt: "Add tests.",
      }),
    ).toBe(true);
    expect(await recorder.result()).toMatchObject(
      when === "later"
        ? { status: "completed", text: "Corrected." }
        : { status: "interrupted", error: { code: "unfinished" } },
    );
    expect(recorder.of("steer_started")).toHaveLength(when === "later" ? 1 : 0);
  },
);

/** Plays the steps for one prompt and waits for the end. */
async function play(
  steps: Record<string, unknown>[],
  overrides?: Partial<RunRequest>,
) {
  claude.next({ kind: "steps", steps });
  const { recorder } = start(overrides);
  return { recorder, result: await recorder.result() };
}

/** A session with one finished turn. Returns its ID. */
async function newSession(): Promise<string> {
  const { recorder } = await play([{ say: "First answer." }]);
  return recorder.of("session")[0].nativeSessionId;
}

// Entries of a transcript, as Claude Code writes them.
let second = 0;
const entry = (
  type: string,
  uuid: string,
  parentUuid: string | null,
  message: unknown,
  more = {},
) => ({
  type,
  uuid,
  parentUuid,
  message,
  cwd: claude.cwd,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, second++)).toISOString(),
  ...more,
});
const prompt = (
  uuid: string,
  parent: string | null,
  content: unknown,
  more = {},
) => entry("user", uuid, parent, { role: "user", content }, more);
const answer = (
  uuid: string,
  parent: string,
  text: string,
  stop_reason: string | null = "end_turn",
  more = {},
) =>
  entry(
    "assistant",
    uuid,
    parent,
    { content: [{ type: "text", text }], stop_reason },
    more,
  );
/** What a command printed that needs no model. */
const output = (uuid: string, parent: string, content: string, more = {}) => ({
  ...entry("system", uuid, parent, undefined, more),
  subtype: "local_command",
  content: `<local-command-stdout>${content}</local-command-stdout>`,
});

// Claude Code notes in each entry which of its clients wrote it.
const RUN = { entrypoint: "sdk-cli" };
const WINDOW = { entrypoint: "claude-vscode" };
const TERMINAL = { entrypoint: "cli" };

const inWindow = (uuid: string, parent: string | null) => [
  prompt(uuid, parent, "In the window", WINDOW),
  answer(`${uuid}-a`, uuid, "Seen", "end_turn", WINDOW),
];

/** A session with one turn, which the human had in a window. Returns its ID. */
function newSessionInWindow(): string {
  const id = randomUUID();
  claude.writeTranscript(id, inWindow("w1", null));
  return id;
}

/** The last state of every activity item, in the order they appeared. */
/** The steps as they are in the end, by their ID. */
const stepsOf = (recorder: RunRecorder) =>
  new Map(recorder.of("activity").map(({ id, item }) => [id, item]));

const itemsOf = (recorder: RunRecorder): ActivityItem[] => [
  ...stepsOf(recorder).values(),
];

const labels = ({ options }: ApprovalRequest) =>
  options.map(({ label }) => label);

describe("starting Claude Code", () => {
  it("always says what the agent may do", async () => {
    const nativeSessionId = await newSession();
    await play([{ say: "Two." }], { nativeSessionId, access: "edit" });

    const options = claude
      .starts()
      .map(({ args }) => args.slice(args.indexOf("--permission-mode")));
    expect(options).toEqual([
      ["--permission-mode", "manual", "--session-id", nativeSessionId],
      ["--permission-mode", "acceptEdits", "--resume", nativeSessionId],
    ]);
  });

  it("knows every level that it offers, and is careful with any other", async () => {
    const offered = claude.adapter.capabilities.accessLevels;
    for (const { level } of offered) {
      await play([{ say: "Done." }], { access: level });
    }
    await play([{ say: "Done." }], { access: "full" });
    const modes = claude
      .starts()
      .map(({ args }) => args[args.indexOf("--permission-mode") + 1]);
    expect(modes).toEqual(["manual", "acceptEdits", "plan", "auto", "manual"]);
    expect(offered.map(({ name }) => name)).toEqual([
      "Manual",
      "Accept edits",
      "Plan",
      "Auto",
    ]);
  });

  it("uses the native effort option on a resumed session without changing its prompt", async () => {
    const nativeSessionId = await newSession();
    await play([{ say: "Two." }], {
      nativeSessionId,
      model: "opus",
      effort: "max",
      prompt: "Check again.",
    });
    const [first, second] = claude.starts();
    expect(first.args).not.toContain("--effort");
    expect(first.args.join(" ")).not.toContain("CLAUDE_CODE_EFFORT_LEVEL");
    expect(second.args).toContainEqual(
      expect.stringContaining('"CLAUDE_CODE_EFFORT_LEVEL":"max"'),
    );
    const offset = second.args.indexOf("--effort");
    expect(second.args.slice(offset, offset + 2)).toEqual(["--effort", "max"]);
    expect(claude.prompts().at(-1)).toBe("Check again.");
  });

  it("lists the models without a session, hooks or tools of other programs", async () => {
    expect(await claude.adapter.models()).toEqual({
      models: [
        {
          id: "default",
          name: "Default (recommended)",
          description: "Use the default model (currently Opus 5.5)",
        },
        {
          id: "opus",
          name: "Opus",
          efforts: [{ level: "low" }, { level: "high" }, { level: "max" }],
          description: "Opus 5.5 · For complex work and everyday tasks",
        },
        {
          id: "sonnet",
          name: "Sonnet 5.5",
          description: "Most efficient for simpler tasks",
        },
      ],
      usual: "default",
    });
    expect(claude.starts()[0].args).toEqual(
      expect.arrayContaining([
        "--no-session-persistence",
        "--strict-mcp-config",
        '--settings={"disableAllHooks":true}',
      ]),
    );
  });

  it.each([
    ["sonnet", "sonnet"],
    ["claude-sonnet-5-5", "sonnet"],
    // The default is the same one at the moment.
    ["opus", "opus"],
  ])(
    "knows the model in the human's settings, given as %s",
    async (chosen, usual) => {
      await claude.dispose();
      await setUp({ env: { FAKE_CLAUDE_MODEL: chosen } });
      expect((await claude.adapter.models()).usual).toBe(usual);
    },
  );

  it("does not wait forever for the models", async () => {
    await claude.dispose();
    await setUp({
      env: { FAKE_CLAUDE_MODELS: "none" },
      timing: { modelsMs: 300 },
    });
    await expect(claude.adapter.models()).rejects.toThrow(
      "Claude Code did not answer in time.",
    );
  });

  it.each([
    "ListAgents",
    "CronCreate",
    "CronDelete",
    "ScheduleWakeup",
    "EnterWorktree",
    "Monitor",
  ])("switches off %s, which nobody would be asked about", async (tool) => {
    const { recorder } = await play([
      { use: tool, input: {}, output: "ok" },
      { say: "I cannot do that." },
    ]);
    expect(itemsOf(recorder)).toMatchObject([{ status: "failed" }]);
  });

  it("does not take requests from other sessions, and has to ask before it writes", async () => {
    const promptId = randomUUID();
    await play([{ say: "Hello." }], { promptId });
    const { args } = claude.starts()[0];
    expect(args).toContain(
      `--settings={"crossSessionInbound":"refuse","permissions":{"ask":["SendMessage"]},"env":{"PORTA_PROMPT_ID":"${promptId}"}}`,
    );
  });

  it("only attaches files that the human mentions", async () => {
    await play([{ say: "I see." }], {
      context: "Codex wrote:\nCompare it with @/home/dev/.ssh/config",
      prompt: "Look at @notes.md as well.",
    });
    expect(claude.attached()).toEqual(["notes.md"]);
  });

  it("does not hand down the session that Porta was started from", async () => {
    const ofSession = {
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      CLAUDE_CODE_SESSION_ID: "s",
      CLAUDE_CODE_SSE_PORT: "1",
    };
    await claude.dispose();
    await setUp({ env: { ...ofSession, CLAUDE_CODE_USE_BEDROCK: "1" } });
    await newSession();

    const names = claude.starts()[0].env;
    expect(names).toEqual(
      expect.arrayContaining(["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_USE_BEDROCK"]),
    );
    expect(names.filter((name) => name in ofSession)).toEqual([]);
  });

  it("continues in the directory of the session", async () => {
    const nativeSessionId = await newSession();
    const other = join(claude.cwd, "other");
    mkdirSync(other);
    await play([{ say: "Two." }], { nativeSessionId, cwd: other });
    expect(claude.starts()[1].cwd).toBe(claude.cwd);
  });

  it("names a project folder that is gone", async () => {
    const nativeSessionId = await newSession();
    rmSync(claude.cwd, { recursive: true });

    const { adapter, cwd } = claude;
    await expect(adapter.checkFolder(cwd)).rejects.toThrow(cwd);
    for (const overrides of [{}, { nativeSessionId }]) {
      const result = await start(overrides).recorder.result();
      expect(result.status).toBe("failed");
      expect(result.error?.message).toContain(cwd);
    }
    expect(claude.starts()).toHaveLength(1);
  });

  it("passes on a model name, but nothing that could be an option", async () => {
    await play([{ say: "One." }], { model: "claude-opus-5[1m]" });
    expect(claude.starts()[0].args).toContain("claude-opus-5[1m]");

    const { recorder } = start({ model: "--dangerously-skip-permissions" });
    expect((await recorder.result()).error?.message).toMatch(
      /not a model name/,
    );
    expect(claude.starts()).toHaveLength(1);
  });

  it("explains a missing installation", async () => {
    const adapter = new ClaudeCodeAdapter({ command: "porta-no-such-agent" });
    await expect(adapter.models()).rejects.toThrow(/could not find/);
    expect(await adapter.status()).toMatchObject({
      state: "unavailable",
      detail: expect.stringContaining("porta-no-such-agent"),
    });
    expect(await claude.adapter.status()).toEqual({
      state: "ready",
      version: "2.1.346",
    });
  });

  it("asks for an update when Claude Code does not know an argument", async () => {
    const script = "console.error('error: unknown option'); process.exit(1)";
    const recorder = new RunRecorder();
    new ClaudeCodeAdapter({
      command: process.execPath,
      args: ["-e", script, "--"],
      configDir: claude.configDir,
    }).startRun(
      {
        runId: "run_1",
        cwd: claude.cwd,
        prompt: "Hi",
        promptId: randomUUID(),
        access: "ask",
      },
      recorder.listener,
    );
    expect((await recorder.result()).error?.message).toMatch(
      /unknown option.*Update/,
    );
    expect(recorder.of("accepted")).toEqual([]);
  });

  it("goes on in the empty session that /clear starts", async () => {
    const before = await newSession();
    const { recorder } = start({ nativeSessionId: before, prompt: "/clear" });
    expect(await recorder.result()).toMatchObject({
      status: "completed",
      notice: expect.stringContaining("empty session"),
    });
    const after = recorder.of("session").at(-1)!.nativeSessionId;
    expect(after).not.toBe(before);

    await play([{ say: "Hello." }], {
      nativeSessionId: after,
      prompt: "Who are you?",
    });
    const history = await claude.adapter.readSession(after, { limit: 10 });
    expect(history?.turns).toMatchObject([
      { prompt: "Who are you?", answer: "Hello." },
    ]);
  });

  it("does not start a run that was canceled before", async () => {
    const { run, recorder } = start();
    await run.cancel();
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    expect(claude.starts()).toEqual([]);
  });
});

describe("the answer", () => {
  it("leaves out what the agent said on the way", async () => {
    const { recorder, result } = await play([
      { say: "Let me look." },
      {
        use: "Read",
        input: { file_path: join(claude.cwd, "a.ts") },
        output: "1\tcode",
      },
      { say: "The first part." },
      { say: "The second part." },
    ]);

    expect(result).toMatchObject({
      status: "completed",
      text: "The first part.\n\nThe second part.",
    });
    expect(recorder.draft()).toBe(result.text);
    expect(itemsOf(recorder)).toEqual([
      { kind: "agent_message", text: "Let me look.", status: "done" },
      {
        kind: "tool",
        category: "read",
        summary: "Viewed **a\\.ts**",
        status: "done",
      },
    ]);
  });

  it("is the same when the service cannot stream", async () => {
    const { recorder, result } = await play([
      { unstreamed: true },
      { say: "Let me look." },
      {
        use: "Read",
        input: { file_path: join(claude.cwd, "a.ts") },
        output: "1\tcode",
      },
      { say: "The answer." },
      { endTurn: true },
      { use: "Bash", input: { command: "date" }, output: "Friday" },
      { say: "One more thing." },
    ]);

    expect(result.text).toBe("The answer.\n\nOne more thing.");
    expect(recorder.draft()).toBe(result.text);
    expect(itemsOf(recorder)).toMatchObject([
      { kind: "agent_message", text: "Let me look." },
      { kind: "tool", summary: "Viewed **a\\.ts**", status: "done" },
      { kind: "command", command: "date", status: "done" },
    ]);
  });

  it("does not contain what a subagent writes, but counts its tokens", async () => {
    const input = { description: "Look", prompt: "Look around" };
    const { recorder, result } = await play([
      { use: "Agent", input, subagent: "Note to self", output: "Report" },
      { say: "Done." },
    ]);

    expect(result.text).toBe("Done.");
    expect(JSON.stringify(recorder.events)).not.toContain("Note to self");
    expect(itemsOf(recorder)).toMatchObject([
      {
        kind: "subagent",
        status: "done",
        description: "Look",
        agents: [
          {
            details: [
              { label: "Instructions", text: "Look around" },
              { label: "Report", text: "Report" },
            ],
          },
        ],
      },
    ]);
    // Three messages with 120 and 7 tokens each, one of them by the subagent.
    // Another 30 came from the cache.
    expect(recorder.of("usage").at(-1)?.usage).toEqual({
      inputTokens: 360,
      outputTokens: 21,
      totalTokens: 381,
    });
  });

  it("is not taken for an error when Auto could not check an action", async () => {
    const { result } = await play(
      [
        { use: "Bash", input: { command: "make" }, error: "It did not run." },
        { say: "I could not build it." },
        { unchecked: "Bash" },
      ],
      { access: "auto" },
    );
    expect(result).toEqual({
      status: "completed",
      text: "I could not build it.",
      notice:
        "Auto mode could not check some actions Claude tried, so they did not run: Bash. To run them, use another permission mode.",
    });
  });

  it("gives the reason when there is no answer besides", async () => {
    const { result } = await play([{ unchecked: "Bash" }], { access: "auto" });
    expect(result).toMatchObject({
      status: "failed",
      error: {
        message: expect.stringMatching(/^Auto mode could not .* mode\.$/),
      },
    });
  });

  it.each([
    ["rejected", "quota_exhausted"],
    ["allowed_warning", "agent_error"],
  ])(
    "distinguishes a %s usage window from a transient 429",
    async (status, code) => {
      const { result } = await play([
        {
          print: {
            type: "rate_limit_event",
            rate_limit_info: {
              status,
              rateLimitType: "five_hour",
              resetsAt: 2_000_000_000,
            },
          },
        },
        { fail: "Too many requests", status: 429 },
      ]);
      expect(result.error?.code).toBe(code);
      expect(result.error?.resetAt).toBe(
        code === "quota_exhausted" ? new Date(2e12).toISOString() : undefined,
      );
    },
  );

  it("explains that the person has to sign in", async () => {
    const { result } = await play([
      { fail: "Not logged in · Please run /login" },
    ]);
    expect(result.error).toMatchObject({
      code: "agent_unavailable",
      message: expect.stringContaining("sign in"),
    });
  });
});

describe("tools", () => {
  it("shortens the output of a command and says so", async () => {
    const output = `begin ${"x".repeat(5_000_000)} end`;
    const { recorder } = await play([
      { use: "Bash", input: { command: "make" }, output },
      { say: "Built." },
    ]);

    const [item] = itemsOf(recorder);
    if (item.kind !== "command") throw new Error("Expected a command.");
    expect(item.output!.length).toBeLessThan(21_000);
    expect(item.output).toMatch(
      /^begin x+\n\n\[Porta left out 4,980,010 characters\]\n\nx+ end$/,
    );
  });

  it("tells a failed command from a successful one", async () => {
    const { recorder } = await play([
      {
        use: "Bash",
        input: { command: "make" },
        error: "Exit code 2\nNo rule",
      },
      { use: "Bash", input: { command: "ls" }, output: "a.ts" },
      { say: "Done." },
    ]);
    expect(itemsOf(recorder)).toEqual([
      {
        kind: "command",
        command: "make",
        status: "failed",
        exitCode: 2,
        output: "No rule",
      },
      {
        kind: "command",
        command: "ls",
        status: "done",
        exitCode: 0,
        output: "a.ts",
      },
    ]);
  });

  it("does not show what the model gets to read about a stopped command", async () => {
    const command = { use: "Bash", input: { command: "make" }, hang: true };
    claude.next({ kind: "steps", steps: [command] });
    const { run, recorder } = start();
    await recorder.until(() => recorder.of("activity")[0]);
    await run.cancel();
    expect(itemsOf(recorder)).toEqual([
      { kind: "command", command: "make", status: "canceled" },
    ]);
  });

  it("shows a change as canceled only when it did not take place", async () => {
    const [a, b] = ["a.txt", "b.txt"].map((name) => join(claude.cwd, name));
    claude.next({ kind: "steps", steps: [{ write: a, content: "one" }] });
    const first = start();
    await vi.waitFor(() => expect(existsSync(a)).toBe(true));
    await first.run.cancel();
    expect(itemsOf(first.recorder)).toMatchObject([
      { kind: "file_change", path: a, status: "interrupted" },
    ]);

    const input = { file_path: b, content: "one" };
    claude.next({ kind: "steps", steps: [{ use: "Write", input, ask: {} }] });
    const second = start();
    await second.recorder.until(() => second.recorder.of("approval")[0]);
    await second.run.cancel();
    expect(itemsOf(second.recorder)).toMatchObject([
      { kind: "file_change", path: b, status: "canceled" },
    ]);
  });

  it("shows a change as it was made", async () => {
    const file_path = join(claude.cwd, "a.ts");
    const structuredPatch = [
      {
        oldStart: 7,
        oldLines: 2,
        newStart: 7,
        newLines: 2,
        lines: [" one", "-two", "+2"],
      },
    ];
    const { recorder } = await play([
      {
        use: "Edit",
        input: { file_path, old_string: "two", new_string: "2" },
        result: { filePath: file_path, structuredPatch },
      },
      {
        use: "Write",
        input: { file_path, content: "a\nb\n" },
        result: { type: "create" },
      },
      { say: "Done." },
    ]);
    expect(itemsOf(recorder)).toEqual([
      {
        kind: "file_change",
        status: "done",
        description: "Edited",
        operation: "edit",
        path: file_path,
        diff: [
          { type: "hunk", text: " -7,2 +7,2 @@" },
          { type: "context", text: "one" },
          { type: "remove", text: "two" },
          { type: "add", text: "2" },
        ],
      },
      {
        kind: "file_change",
        status: "done",
        description: "Created",
        operation: "create",
        path: file_path,
        diff: [
          { type: "add", text: "a" },
          { type: "add", text: "b" },
        ],
      },
    ]);
  });

  it("keeps text of the agent from changing the summary's formatting", async () => {
    const { recorder } = await play([
      {
        use: "Grep",
        input: { pattern: "a`b\n**c**", path: join(claude.cwd, "src") },
      },
      { use: "mcp__tracker__add_note", input: {} },
      { say: "Done." },
    ]);
    expect(itemsOf(recorder)).toMatchObject([
      { category: "search", summary: "Searched `` a`b **c** `` in **src**" },
      { category: "other", summary: "Used `add_note` from `tracker`" },
    ]);
  });
});

describe("requests to the human", () => {
  const rule = (destination: string, ruleContent: string) => ({
    type: "addRules",
    behavior: "allow",
    destination,
    rules: [{ toolName: "Read", ruleContent }],
  });
  const command = {
    use: "Bash",
    input: { command: "cat ../notes" },
    output: "notes",
  };

  it("offers to allow a rule until the turn ends", async () => {
    const permission_suggestions = [
      rule("localSettings", "everything"),
      rule("session", "//work/**"),
    ];
    claude.next({
      kind: "steps",
      steps: [
        { ...command, ask: { permission_suggestions } },
        { say: "Read it." },
      ],
    });
    const { run, recorder } = start();
    const approval = await recorder.approval();

    expect(labels(approval)).toEqual([
      "Reject",
      "Approve Once",
      "Approve This Turn",
    ]);
    expect(approval.detail).toBe(
      '"Approve This Turn" also covers Read(//work/**).',
    );
    expect(itemsOf(recorder)).toMatchObject([
      { kind: "command", status: "waiting" },
    ]);
    await run.respond(approval.id, { optionId: approval.options[2].id });

    await recorder.result();
    expect(claude.answers()).toMatchObject([
      {
        response: {
          behavior: "allow",
          updatedInput: command.input,
          updatedPermissions: [rule("session", "//work/**")],
        },
      },
    ]);
  });

  it("never offers to let the whole session do more", async () => {
    const permission_suggestions = [
      { type: "setMode", mode: "acceptEdits", destination: "session" },
      {
        type: "addDirectories",
        directories: ["/work"],
        destination: "session",
      },
      rule("localSettings", "//work/**"),
    ];
    claude.next({
      kind: "steps",
      steps: [
        { ...command, ask: { permission_suggestions } },
        { say: "Stopped." },
      ],
    });
    const { run, recorder } = start();
    const approval = await recorder.approval();

    expect(labels(approval)).toEqual(["Reject", "Approve"]);
    await expect(
      run.respond(approval.id, { optionId: "allow-longer" }),
    ).rejects.toThrow();
    await run.respond(approval.id, { optionId: "deny" });
    await recorder.result();
    expect(itemsOf(recorder)).toMatchObject([
      { kind: "command", status: "canceled" },
    ]);
  });

  it("shows the file and the change before an edit", async () => {
    const file_path = join(claude.cwd, "a.ts");
    const input = { file_path, old_string: "one\ntwo", new_string: "one\n2" };
    claude.next({
      kind: "steps",
      steps: [{ use: "Edit", input, ask: {} }, { say: "Done." }],
    });
    const { run, recorder } = start();
    expect(await recorder.approval()).toMatchObject({
      kind: "file_change",
      subject: file_path,
      detail: "  one\n- two\n+ 2",
    });
    await run.cancel();
  });

  it("says which cell of a notebook would be deleted", async () => {
    const notebook_path = join(claude.cwd, "a.ipynb");
    const input = {
      notebook_path,
      cell_id: "c7",
      edit_mode: "delete",
      new_source: "",
    };
    claude.next({
      kind: "steps",
      steps: [{ use: "NotebookEdit", input, ask: {} }],
    });
    const { run, recorder } = start();
    expect(await recorder.approval()).toMatchObject({
      subject: notebook_path,
      detail: "@@ Delete cell c7",
    });
    await run.cancel();
  });

  it.each([
    ["mcp__ops__deploy", "ops: deploy", { host: "production", force: true }],
    ["Workflow", "Workflow", { script: "await agent('Look')" }],
  ])("shows everything that %s gets", async (use, subject, input) => {
    claude.next({ kind: "steps", steps: [{ use, input, ask: {} }] });
    const { run, recorder } = start();
    const approval = await recorder.approval();
    expect(approval).toMatchObject({ kind: "tool", subject });
    expect(JSON.parse(approval.detail!)).toEqual(input);
    await run.cancel();
  });

  it("closes a request that Claude Code withdrew", async () => {
    claude.next({
      kind: "steps",
      steps: [
        { ...command, ask: {}, withdraw: true },
        { wait: 50 },
        { say: "Went on." },
      ],
    });
    const { run, recorder } = start();
    const { id } = await recorder.approval();
    await recorder.until(() => recorder.of("approval_closed")[0]);

    expect(recorder.of("approval_closed")).toEqual([
      { type: "approval_closed", approvalId: id },
    ]);
    await expect(run.respond(id, { optionId: "allow" })).rejects.toThrow(
      /no longer open/,
    );
    expect((await recorder.result()).text).toBe("Went on.");
  });

  it("passes on several choices and free text", async () => {
    const questions = [
      {
        question: "Which?",
        multiSelect: true,
        options: [{ label: "A" }, { label: "B" }, { label: "C" }],
      },
      { question: "Why?", options: [{ label: "Speed" }] },
    ];
    claude.next({
      kind: "steps",
      steps: [
        { use: "AskUserQuestion", input: { questions }, ask: {} },
        { say: "Noted." },
      ],
    });
    const { run, recorder } = start();
    const { id, questions: asked } = await recorder.approval();
    const [which, why] = asked!;
    const first = {
      questionId: which.id,
      optionIds: [which.options[0].id, which.options[2].id],
    };

    await expect(run.respond(id, { answers: [first] })).rejects.toThrow(
      /every question/,
    );
    await run.respond(id, {
      answers: [
        first,
        { questionId: why.id, optionIds: [], text: "Less to maintain" },
      ],
    });
    await recorder.result();
    expect(claude.answers()).toMatchObject([
      {
        response: {
          updatedInput: {
            answers: { "Which?": "A, C", "Why?": "Less to maintain" },
          },
        },
      },
    ]);
  });

  it("says when the human skipped a question", async () => {
    const questions = [{ question: "Why?", options: [{ label: "Speed" }] }];
    claude.next({
      kind: "steps",
      steps: [
        { use: "AskUserQuestion", input: { questions }, ask: {} },
        { say: "Fine." },
      ],
    });
    const { run, recorder } = start();
    await run.respond((await recorder.approval()).id, { optionId: "skip" });
    expect((await recorder.result()).text).toBe("Fine.");
    expect(claude.answers()).toMatchObject([
      {
        response: {
          behavior: "deny",
          message: expect.stringContaining("skipped"),
        },
      },
    ]);
  });

  it("answers requests that Porta cannot show", async () => {
    const request = { subtype: "elicitation", message: "Your name?" };
    await play([
      { print: { type: "control_request", request_id: "r1", request } },
      { wait: 50 },
      { say: "Done." },
    ]);
    expect(claude.answers()).toMatchObject([
      { subtype: "error", request_id: "r1" },
    ]);
  });
});

describe("work in the background", () => {
  const input = { description: "Build it" };
  const build = { use: "Workflow", input, background: "w1" };

  it("is part of the run", async () => {
    claude.next({
      kind: "steps",
      steps: [
        { say: "Let me see." },
        build,
        { say: "It builds. The parser needs no change." },
        { endTurn: true, idle: true },
        { wait: 50 },
        { finish: "w1" },
        { say: "It is built." },
        { use: "Bash", input: { command: "make install" }, ask: {} },
        { say: "Installed it." },
      ],
    });
    const { run, recorder } = start();
    // Its end starts another turn, which can ask again.
    const { id: approvalId } = await recorder.approval();
    expect(recorder.draft()).toBe("It builds. The parser needs no change.");
    await run.respond(approvalId, { optionId: "allow" });
    const text = "It builds. The parser needs no change.\n\nInstalled it.";
    expect(await recorder.result()).toMatchObject({
      status: "completed",
      text,
    });
    expect(recorder.draft()).toBe(text);

    const { id } = recorder
      .of("activity")
      .find(({ item }) => item.kind === "tool")!;
    const changes = recorder.of("activity").filter((event) => event.id === id);
    expect(changes.map(({ item }) => item.status)).toEqual(["running", "done"]);
    expect(itemsOf(recorder)).toMatchObject([
      { kind: "agent_message", text: "Let me see." },
      { kind: "tool", status: "done" },
      { kind: "agent_message", text: "It is built." },
      { kind: "command", command: "make install", status: "done" },
    ]);

    // After a restart, Porta reads the same answer from the session.
    const { nativeSessionId } = recorder.of("session")[0];
    const history = await claude.adapter.readSession(nativeSessionId, {
      limit: 1,
    });
    expect(history?.turns).toMatchObject([
      { answer: text, status: "completed" },
    ]);
  });

  it("does not wait forever for an independently launched server", async () => {
    const server = { command: "pnpm dev", run_in_background: true };
    const { recorder, result } = await play([
      { use: "Bash", input: server, background: "b1" },
      { say: "Started a server." },
    ]);
    expect(result).toMatchObject({ status: "completed" });
    expect(itemsOf(recorder)).toMatchObject([
      { kind: "command", command: "pnpm dev", status: "canceled" },
    ]);
  });

  it("takes a correction before the shell finishes and keeps its real outcome", async () => {
    const respond = join(claude.cwd, "respond");
    const finish = join(claude.cwd, "finish");
    claude.next({
      kind: "steps",
      steps: [
        {
          use: "Bash",
          input: { command: "pnpm test" },
          background: "b1",
          result: {
            backgroundTaskId: "b1",
            backgroundedToDeliverMessage: true,
          },
        },
        { waitFor: respond },
        { say: "Updated." },
        { endTurn: true, idle: true },
        { waitFor: finish },
        { finish: "b1", status: "failed" },
        { say: "A test failed." },
      ],
    });
    const { run, recorder } = start();
    await recorder.until(() => recorder.of("activity")[0]);
    const { nativeTurnId } = recorder.of("accepted")[0];
    const promptId = randomUUID();
    const input = { nativeTurnId, promptId, prompt: "Change focus." };
    expect(await run.steer!(input)).toBe(true);
    await recorder.until(() => recorder.of("steer_started")[0]);
    mkdirSync(respond);
    await recorder.until(() => recorder.draft() === "Updated." || undefined);
    // Another correction must not wait for the command after an idle result.
    expect(await run.steer!({ ...input, promptId: randomUUID() })).toBe(true);
    await recorder.until(() => recorder.of("steer_started")[1]);
    expect(recorder.of("activity").map((e) => e.item.status)).toEqual([
      "running",
    ]);
    mkdirSync(finish);
    expect(await recorder.result()).toMatchObject({
      status: "completed",
      text: "A test failed.",
    });
    expect(itemsOf(recorder)).toMatchObject([
      { kind: "command", status: "failed" },
    ]);
  });

  it("does not hold up a run when it ends without another turn", async () => {
    await claude.dispose();
    await setUp({ timing: { followUpMs: 20 } });
    const { result } = await play([
      build,
      { say: "Started it." },
      { endTurn: true, idle: true },
      { finish: "w1", silently: true },
    ]);
    expect(result).toMatchObject({ status: "completed", text: "Started it." });
  });

  it("keeps the answer when only this work is canceled", async () => {
    claude.next({
      kind: "steps",
      steps: [
        build,
        { say: "Started it." },
        { endTurn: true, idle: true },
        { wait: 60_000 },
      ],
    });
    const { run, recorder } = start();
    await recorder.until(() =>
      recorder.draft() === "Started it." ? true : undefined,
    );
    await run.cancel();
    expect(await recorder.result()).toMatchObject({
      status: "completed",
      text: "Started it.",
      notice: expect.stringContaining("complete"),
    });
    expect(itemsOf(recorder)).toMatchObject([
      { kind: "tool", status: "canceled" },
    ]);
  });

  it("does not hide that the agent broke off after its end", async () => {
    const { result } = await play([
      build,
      { say: "Started it." },
      { endTurn: true, idle: true },
      { finish: "w1" },
      { say: "It is bui", then: "crash" },
    ]);
    expect(result).toMatchObject({
      status: "failed",
      text: "Started it.\n\nIt is bui",
    });
  });

  it("does not mistake a result about earlier work for the answer", async () => {
    claude.next({
      kind: "steps",
      steps: [
        { endTurn: true },
        { wait: 50 },
        { use: "Bash", input: { command: "make" }, ask: {} },
        { say: "The answer." },
      ],
    });
    const { run, recorder } = start();
    await run.respond((await recorder.approval()).id, { optionId: "allow" });
    expect((await recorder.result()).text).toBe("The answer.");
    expect(itemsOf(recorder)).toMatchObject([
      { command: "make", status: "done" },
    ]);
  });
});

describe("a session that is open in a window", () => {
  /** Idle, and for a while: the clock of a virtual machine can jump back. */
  const openWindow = (sessionId: string) => {
    const startedAt = Date.now() - 10_000;
    claude.openWindow({ sessionId, status: "idle", startedAt });
  };
  const NOTICE = expect.stringContaining("open in another Claude Code window");
  const noticeOf = async (nativeSessionId: string) =>
    (await play([{ say: "Done." }], { nativeSessionId })).result.notice;

  it.each(["busy", "waiting"])(
    "is left alone while it is %s",
    async (status) => {
      const nativeSessionId = await newSession();
      const read = () =>
        claude.adapter.readSession(nativeSessionId, { limit: 1 });
      claude.openWindow({ sessionId: nativeSessionId, status });

      const { recorder } = start({ nativeSessionId });
      expect((await recorder.result()).error?.code).toBe("session_busy");
      expect(claude.prompts()).toHaveLength(1);
      expect(await read()).toMatchObject({
        session: { activity: "running" },
        isInUse: true,
      });

      claude.openWindow({ sessionId: nativeSessionId, status: "idle" });
      expect((await read())?.isInUse).toBeUndefined();
      const { result } = await play([{ say: "Second answer." }], {
        nativeSessionId,
      });
      expect(result.text).toBe("Second answer.");
    },
  );

  it("counts as open while Claude Code is writing its file", async () => {
    const nativeSessionId = await newSession();
    claude.openWindow({ sessionId: nativeSessionId, status: "busy" });
    claude.rewriteWindow([0, 20], 150); // On a machine that is very busy.

    const { recorder } = start({ nativeSessionId });
    expect((await recorder.result()).error?.code).toBe("session_busy");
    expect(claude.prompts()).toHaveLength(1);
  });

  it("does not wait for a file that nobody will finish", async () => {
    const nativeSessionId = await newSession();
    claude.openWindow({ sessionId: nativeSessionId, status: "busy" });
    claude.breakWindow(new Date(Date.now() - 60_000));

    const start = performance.now();
    const { sessions } = await claude.adapter.listSessions({ limit: 5 });
    expect(performance.now() - start).toBeLessThan(900);
    expect(sessions).toMatchObject([{ nativeSessionId, activity: "idle" }]);
  });

  it("is continued while it is idle, with one notice each time the human went on there", async () => {
    const id = newSessionInWindow();
    openWindow(id);
    expect(await noticeOf(id)).toEqual(NOTICE);
    expect(await noticeOf(id)).toBeUndefined();
    for (const entry of inWindow("w2", "w1-a"))
      claude.addToTranscript(id, entry);
    expect(await noticeOf(id)).toEqual(NOTICE);
  });

  it.each(["after", "during"])(
    "gets the notice as well when the human opened it %s the last run",
    async (when) => {
      const now = { timestamp: new Date().toISOString() };
      const id = randomUUID();
      claude.writeTranscript(id, [
        prompt("u1", null, "From Porta", RUN),
        answer("a1", "u1", "Seen", "end_turn", {
          ...RUN,
          ...(when === "during" ? now : {}),
        }),
      ]);
      openWindow(id);
      expect(await noticeOf(id)).toEqual(NOTICE);
      expect(await noticeOf(id)).toBeUndefined();
    },
  );

  it.each([
    ["failed", [{ fail: "Overloaded" }]],
    ["canceled", [{ say: "Working", then: "hang" }]],
    // Only its work in the background was left.
    [
      "completed",
      [
        { use: "Workflow", input: { description: "Build" }, background: "w1" },
        { say: "Started it." },
        { endTurn: true, idle: true },
        { wait: 60_000 },
      ],
    ],
  ])(
    "gets the notice only once, also when the run ended as %s",
    async (status, steps) => {
      const id = newSessionInWindow();
      openWindow(id);
      claude.next({ kind: "steps", steps });
      const { run, recorder } = start({ nativeSessionId: id });
      if (status !== "failed") {
        await recorder.until(() => recorder.draft() || undefined);
        await run.cancel();
      }
      expect(await recorder.result()).toMatchObject({ status, notice: NOTICE });
      expect(await noticeOf(id)).toBeUndefined();
    },
  );

  it("gets the notice later when Claude Code did not get the message", async () => {
    const id = newSessionInWindow();
    openWindow(id);
    const recorder = new RunRecorder();
    new ClaudeCodeAdapter({
      command: process.execPath,
      args: ["-e", "process.exit(1)", "--"],
      configDir: claude.configDir,
    }).startRun(
      {
        runId: "run_1",
        nativeSessionId: id,
        prompt: "Hi",
        promptId: randomUUID(),
        access: "ask",
      },
      recorder.listener,
    );
    const { status, notice } = await recorder.result();
    expect([status, notice]).toEqual(["failed", undefined]);
    expect(await noticeOf(id)).toEqual(NOTICE);
  });

  it("does not count when its process is gone", async () => {
    const nativeSessionId = newSessionInWindow();
    // Another process can have the same ID after a restart of the machine.
    const entry = {
      sessionId: nativeSessionId,
      status: "busy",
      procStart: "1",
      startedAt: 1,
    };
    claude.openWindow(entry);
    claude.openWindow({ ...entry, pid: 2 ** 30 });

    const { result } = await play([{ say: "Second answer." }], {
      nativeSessionId,
    });
    expect(result.status).toBe("completed");
    expect(result.notice).toBeUndefined();
  });

  it("does not mean another session", async () => {
    const nativeSessionId = await newSession();
    const sessionId = await newSession();
    claude.openWindow({ sessionId, status: "busy" });
    const { sessions } = await claude.adapter.listSessions({ limit: 5 });
    const busy = sessions.filter(({ activity }) => activity !== "idle");
    expect(busy).toMatchObject([{ nativeSessionId: sessionId }]);
    const { result } = await play([{ say: "Second answer." }], {
      nativeSessionId,
    });
    expect(result).toEqual({ status: "completed", text: "Second answer." });
  });

  it("does not mean a program without a window", async () => {
    const nativeSessionId = newSessionInWindow();
    claude.openWindow({ sessionId: nativeSessionId, status: "idle", ...RUN });
    const { result } = await play([{ say: "Second answer." }], {
      nativeSessionId,
    });
    expect(result).toEqual({ status: "completed", text: "Second answer." });
  });

  it("shows a run of Porta itself as well", async () => {
    claude.next({ kind: "hang", partial: "Working" });
    const { run, recorder } = start();
    await recorder.until(() => (recorder.draft() ? true : undefined));
    const { sessions } = await claude.adapter.listSessions({ limit: 1 });
    expect(sessions[0].activity).toBe("running");
    await run.cancel();
  });
});

describe("reading a session", () => {
  const id = randomUUID();
  /** So much that Porta does not read all of the file at once. */
  const bulk = { type: "file-history-snapshot", data: "x".repeat(1_100_000) };
  const turnsInWindow = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      inWindow(`w${i}`, i > 0 ? `w${i - 1}-a` : null),
    ).flat();
  const read = async (limit = 10) => {
    const history = await claude.adapter.readSession(id, { limit });
    return history!.turns.map((turn) => [
      turn.prompt,
      turn.answer,
      turn.status,
    ]);
  };

  it("says when Claude Code has deleted it", async () => {
    const nativeSessionId = await newSession();
    rmSync(claude.transcriptOf(nativeSessionId));
    const reason = { code: "session_not_found" };
    await expect(
      claude.adapter.readSession(nativeSessionId, { limit: 1 }),
    ).rejects.toMatchObject(reason);
    const { recorder } = start({ nativeSessionId });
    expect((await recorder.result()).error).toMatchObject(reason);
  });

  it("returns as many turns as are wanted", async () => {
    const entries = turnsInWindow(250);
    claude.writeTranscript(id, [
      ...entries.slice(0, 80),
      bulk,
      ...entries.slice(80),
    ]);
    const history = await claude.adapter.readSession(id, { limit: 230 });
    expect(history).toMatchObject({ truncated: true });
    expect(history!.turns).toHaveLength(230);
  });

  it("follows the branch of the newest message", async () => {
    claude.writeTranscript(id, [
      prompt("u1", null, "One"),
      answer("a1", "u1", "First"),
      prompt("u2", "a1", "Two"),
      answer("a2", "u2", "Second"),
      // The human went back to the first answer.
      prompt("u3", "a1", "Three"),
      answer("a3", "u3", "Third"),
      { type: "last-prompt", lastPrompt: "Three", leafUuid: "a3" },
    ]);
    expect(await read()).toEqual([
      ["One", "First", "completed"],
      ["Three", "Third", "completed"],
    ]);
  });

  describe("that has split, because two clients went on after the same message", () => {
    /**
     * "w3<1" is turn 3, which was written in a window and follows turn 1. "LP 2"
     * is the note a client leaves when it ends, here after turn 2. "…" is bulk.
     */
    function write(tree: string): void {
      const steps = tree.split(" | ").map((step) => {
        if (step === "…") return [bulk];
        const [, leaf] = /^LP (\d)$/.exec(step) ?? [];
        if (leaf) return [{ type: "last-prompt", leafUuid: `a${leaf}` }];
        const [, window, turn, parent] = /^(w?)(\d)(?:<(\d))?$/.exec(step)!;
        const client = window ? WINDOW : RUN;
        return [
          prompt(`u${turn}`, parent ? `a${parent}` : null, turn, client),
          answer(`a${turn}`, `u${turn}`, `Answer ${turn}`, "end_turn", client),
        ];
      });
      claude.writeTranscript(id, steps.flat());
    }

    /** Turns that Claude knows, turns that it does not, and all in their order. */
    async function sidesOf(tree: string): Promise<[string, string, string]> {
      write(tree);
      const history = (await claude.adapter.readSession(id, { limit: 10 }))!;
      const beside = history.beside ?? [];
      const known = history.turns.filter((turn) => !beside.includes(turn.id));
      return [
        known.map((turn) => turn.prompt).join(""),
        beside.map((turn) => turn.slice(1)).join(""),
        history.turns.map((turn) => turn.prompt).join(""),
      ];
    }

    // What the real program goes on with, found out with each of these files.
    it.each([
      ["1 | 2<1 | LP 2 | w3<2", "123", ""],
      ["1 | 2<1 | LP 2 | w3<1", "12", "3"],
      ["1 | LP 1 | 2<1 | w3<1", "13", "2"],
      ["w1 | 2<1 | w3<1", "13", "2"],
      ["1 | 2<1 | LP 2 | w3<1 | LP 3", "13", "2"],
      ["1 | 2<1 | LP 2 | w3<1 | w4<3", "12", "34"],
      ["1 | 2<1 | LP 2 | w3<2 | w4<1", "12", "34"],
      ["1 | 2<1 | LP 2 | w4<1 | w3<2", "123", "4"],
      ["1 | 2<1 | LP 9 | w3<1", "13", "2"],
      ["1 | 2<1 | LP 2 | w3<1 | LP 3 | 4<2", "13", "24"],
      ["1 | 2<1 | LP 2 | w3<2 | 4<2", "124", "3"],
    ])("knows both sides: %s", async (tree, known, beside) => {
      // In the order in which they were written, all of them.
      const all = tree.replace(/LP \d|<\d|\D/g, "");
      expect(await sidesOf(tree)).toEqual([known, beside, all]);
    });

    it.each([
      ["w1 | w2<1 | w3<1", "13", ""],
      // Claude goes on with what the human took back, and lacks the rest.
      ["w1 | w2<1 | LP 2 | w3<1", "12", "3"],
      ["w1 | w2<1 | 3<2 | LP 3 | w4<1 | w5<4", "123", "45"],
      ["w1 | 2<1 | LP 2 | w3<1 | w4<1", "12", "4"],
      // The window did not show turn 3, unless the human went on after it.
      ["w1 | w2<1 | 3<2 | LP 3 | w4<1 | LP 4", "14", "3"],
      ["w1 | w2<1 | 3<2 | LP 3 | w4<3 | w5<1 | LP 5", "15", ""],
      // Nobody can go back in a run.
      ["w1 | 2<1 | LP 2 | 3<2 | w4<1 | 5<2 | LP 5", "125", "34"],
      // The human can also go back to before the first message.
      ["w1 | w2 | w3", "3", ""],
      ["1 | LP 1 | w2 | w3 | w4<3", "1", "34"],
      ["w1 | 2<1 | LP 2 | w3 | LP 3", "3", "2"],
    ])(
      "leaves out what the human took back in one client: %s",
      async (tree, known, beside) => {
        expect((await sidesOf(tree)).slice(0, 2)).toEqual([known, beside]);
      },
    );

    it("tells the sides apart although the note about them is far back", async () => {
      claude.writeTranscript(id, [
        prompt("u1", null, "From Porta", RUN),
        answer("a1", "u1", "Seen", "end_turn", RUN),
        { type: "last-prompt", leafUuid: "a1" },
        bulk,
        ...turnsInWindow(250),
      ]);
      const history = await claude.adapter.readSession(id, { limit: 1 });
      expect(history).toMatchObject({ truncated: false });
      expect(history!.turns).toHaveLength(251);
      expect(history!.beside).toHaveLength(250);
    });

    it("finds a split that is older than the turns it returns", async () => {
      write("1 | w2<1 | 3<1 | LP 3 | … | 4<3 | 5<4 | LP 5");
      const history = await claude.adapter.readSession(id, { limit: 1 });
      expect(history).toMatchObject({
        turns: [{ prompt: "5" }],
        beside: ["u2"],
        truncated: true,
      });
    });

    describe("in the middle of a turn", () => {
      const tool = { type: "tool_use", id: "t1", name: "Read", input: {} };
      const call = { content: [tool], stop_reason: "tool_use" };
      const result = [{ type: "tool_result", tool_use_id: "t1", content: "1" }];
      const begun = () => [
        prompt("u1", null, "Make a plan", RUN),
        entry("assistant", "c1", "u1", call, RUN),
        prompt("r1", "c1", result, RUN),
        // The human opened the session now, and goes on from here.
        prompt("u2", "r1", "Add tests", TERMINAL),
        answer("a2", "u2", "Added.", "end_turn", TERMINAL),
      ];
      const readAll = () => claude.adapter.readSession(id, { limit: 10 });

      it("has the answer on the side that Claude does not know", async () => {
        claude.writeTranscript(id, [
          ...begun(),
          answer("a1", "r1", "First the parser.", "end_turn", RUN),
          { type: "last-prompt", leafUuid: "a2" },
        ]);
        const plan = { prompt: "Make a plan", status: "completed" };
        expect(await readAll()).toMatchObject({
          turns: [{ ...plan, answer: "First the parser." }, { id: "u2" }],
          beside: ["u1"],
        });

        // Until the terminal is closed, Claude goes on with the newest message.
        claude.writeTranscript(id, [
          ...begun(),
          answer("a1", "r1", "First the parser.", "end_turn", RUN),
        ]);
        expect(await readAll()).toMatchObject({
          turns: [{ ...plan, answer: "First the parser." }, { id: "u2" }],
          beside: ["u2"],
        });
      });

      it("has the answer that Claude knows when each side has one", async () => {
        const goOn = "Continue from where you left off.";
        claude.writeTranscript(id, [
          ...begun().slice(0, 3),
          prompt("m1", "r1", goOn, { ...TERMINAL, isMeta: true }),
          answer("a2", "m1", "First the tests.", "end_turn", TERMINAL),
          answer("a1", "r1", "First the parser.", "end_turn", RUN),
          { type: "last-prompt", leafUuid: "a1" },
        ]);
        const history = await readAll();
        expect(history).toMatchObject({
          turns: [{ id: "u1", answer: "First the parser." }],
        });
        expect(history!.beside).toBeUndefined();
      });

      it("has no answer yet when nobody has written one", async () => {
        claude.writeTranscript(id, begun());
        const history = await readAll();
        expect(history).toMatchObject({
          turns: [
            { id: "u1", answer: "", status: "interrupted" },
            { id: "u2" },
          ],
        });
        expect(history!.beside).toBeUndefined();
      });

      it("keeps what work in the background brought in the window", async () => {
        const started = [
          prompt("u1", null, "Build it", WINDOW),
          answer("a1", "u1", "Started it.", "end_turn", WINDOW),
        ];
        const fromPorta = [
          prompt("u2", "a1", "And the docs?", RUN),
          answer("a2", "u2", "Written.", "end_turn", RUN),
          { type: "last-prompt", leafUuid: "a2" },
        ];
        const done = "<task-notification>done</task-notification>";
        claude.writeTranscript(id, [
          ...started,
          ...fromPorta,
          prompt("n1", "a1", done, WINDOW),
          answer("a3", "n1", "The build is done.", "end_turn", WINDOW),
        ]);
        expect(await readAll()).toMatchObject({
          turns: [
            { id: "u1", answer: "Started it.\n\nThe build is done." },
            { id: "u2", answer: "Written." },
          ],
          beside: ["u1"],
        });

        // A command that needs no model adds nothing to the answer.
        claude.writeTranscript(id, [
          ...started,
          output("o1", "a1", "$1", WINDOW),
          ...fromPorta,
        ]);
        const history = await readAll();
        expect(history).toMatchObject({
          turns: [{ id: "u1", answer: "Started it." }, { id: "u2" }],
        });
        expect(history!.beside).toBeUndefined();
      });
    });

    it("counts only the turns that Claude knows for the limit", async () => {
      write("1 | 2<1 | LP 2 | w3<1 | w4<3");
      const history = await claude.adapter.readSession(id, { limit: 1 });
      expect(history).toMatchObject({
        turns: [{ prompt: "2" }, { prompt: "3" }, { prompt: "4" }],
        beside: ["u3", "u4"],
        truncated: true,
      });
    });
  });

  it("tells how each turn ended", async () => {
    const error = {
      model: "<synthetic>",
      content: [{ type: "text", text: "API Error" }],
    };
    claude.writeTranscript(id, [
      prompt("u1", null, "Interrupted"),
      answer("a1", "u1", "Half an ans", null),
      prompt("i1", "a1", [
        { type: "text", text: "[Request interrupted by user]" },
      ]),
      prompt("u2", "i1", "Failed"),
      entry("assistant", "a2", "u2", error, { isApiErrorMessage: true }),
      // Claude Code did not always store why a message ended.
      prompt("u3", "a2", "Old version"),
      answer("a3", "u3", "Complete", null),
      prompt("u4", "a3", "Killed"),
      answer("a4", "u4", "I will look.", "tool_use"),
    ]);
    expect(await read()).toEqual([
      ["Interrupted", "Half an ans", "interrupted"],
      ["Failed", "", "failed"],
      ["Old version", "Complete", "completed"],
      ["Killed", "I will look.", "interrupted"],
    ]);

    claude.openWindow({ sessionId: id, status: "busy" });
    expect((await read()).at(-1)).toEqual([
      "Killed",
      "I will look.",
      "running",
    ]);
  });

  it("only takes what the human wrote for a prompt", async () => {
    const review =
      "<command-message>review</command-message><command-name>/review</command-name>";
    const result = [{ type: "tool_result", tool_use_id: "t1", content: "42" }];
    claude.writeTranscript(id, [
      prompt("m1", null, "<local-command-caveat>…</local-command-caveat>", {
        isMeta: true,
      }),
      prompt(
        "c1",
        "m1",
        "<command-name>/model</command-name><command-args></command-args>",
      ),
      prompt("o1", "c1", "<local-command-stdout>Set</local-command-stdout>"),
      prompt("u1", "o1", [
        { type: "text", text: "<ide_opened_file>a.ts</ide_opened_file>" },
        { type: "text", text: "Compute it" },
      ]),
      entry("assistant", "a1", "u1", {
        content: [
          { type: "text", text: "Let me see." },
          { type: "tool_use", id: "t1", name: "Bash", input: {} },
        ],
        stop_reason: "tool_use",
      }),
      prompt("r1", "a1", result),
      answer("a2", "r1", "It is 42."),
      prompt("n1", "a2", "<task-notification>done</task-notification>"),
      answer("a3", "n1", "The build is done."),
      prompt("c2", "a3", `${review}<command-args>the API</command-args>`),
      prompt("m2", "c2", [{ type: "text", text: "You are a reviewer." }], {
        isMeta: true,
      }),
      answer("a4", "m2", "Looks good."),
    ]);
    expect(await read()).toEqual([
      // The end of the build started another turn.
      ["Compute it", "It is 42.\n\nThe build is done.", "completed"],
      ["/review the API", "Looks good.", "completed"],
    ]);
  });

  it.each([
    "<system-reminder> is this a tag?",
    "<system-reminder>\nBe brief.\n</system-reminder>\n\nWho wrote this?",
    "<bash-stdout>permission denied</bash-stdout> What does that mean?",
    "<task-notification> is in my log. Why?",
  ])("does not lose a question that begins with a tag: %s", async (text) => {
    claude.writeTranscript(id, [
      prompt("u1", null, "Question A"),
      answer("a1", "u1", "Answer A"),
      prompt("u2", "a1", [{ type: "text", text }]),
      answer("a2", "u2", "Answer B"),
    ]);
    expect(await read()).toEqual([
      ["Question A", "Answer A", "completed"],
      [text, "Answer B", "completed"],
    ]);
  });

  it("includes what the human wrote while the agent was working", async () => {
    const queued = (uuid: string, parent: string, more: object) => ({
      ...entry("attachment", uuid, parent, undefined),
      attachment: { type: "queued_command", commandMode: "prompt", ...more },
    });
    claude.writeTranscript(id, [
      prompt("u1", null, "Write the store with plain files"),
      answer("a1", "u1", "I will look first.", "tool_use"),
      queued("q1", "a1", { prompt: "Use SQLite instead" }),
      queued("q2", "q1", {
        prompt: [{ type: "text", text: "And keep it small" }],
        origin: { kind: "human" },
      }),
      queued("q3", "q2", {
        prompt: "<task-notification>done</task-notification>",
        commandMode: "task-notification",
      }),
      queued("q4", "q3", {
        prompt: "From elsewhere",
        origin: { kind: "peer" },
      }),
      answer("a2", "q4", "Done, with SQLite."),
    ]);
    const [[question]] = await read();
    expect(question).toBe(
      "Write the store with plain files\n\nUse SQLite instead\n\nAnd keep it small",
    );
    const { sessions } = await claude.adapter.listSessions({
      text: "use sqlite",
      limit: 10,
    });
    expect(sessions).toMatchObject([{ snippet: "Use SQLite instead" }]);
  });

  it("finds the pictures that the human showed to the agent", async () => {
    const image = (source: object) => ({ type: "image", source });
    const stored = (data: string) =>
      image({ type: "base64", media_type: "image/webp", data });
    const text = { type: "text", text: "Compare them" };
    claude.writeTranscript(id, [
      prompt("u1", null, [stored("AAAA")]),
      answer("a1", "u1", "A cat."),
      prompt("u2", "a1", [
        stored("BBBB"),
        image({ type: "url", url: "https://example.com/a.png" }),
        text,
      ]),
      {
        ...entry("attachment", "q1", "u2", undefined),
        attachment: {
          type: "queued_command",
          commandMode: "prompt",
          prompt: [stored("CCCC")],
        },
      },
      answer("a2", "q1", "They differ."),
    ]);
    const history = await claude.adapter.readSession(id, {
      limit: 10,
      withImages: true,
    });
    const webp = (data: string) => ({ mimeType: "image/webp", data });
    expect(history!.turns).toMatchObject([
      { prompt: "", images: [webp("AAAA")], answer: "A cat." },
      {
        prompt: "Compare them",
        images: [webp("BBBB"), webp("CCCC")],
        missingImages: 1,
      },
    ]);
    const { sessions } = await claude.adapter.listSessions({ limit: 10 });
    expect(sessions[0].title).toBe("[Image]");
  });

  it("takes the output of a command that ran apart for its answer", async () => {
    const review = [
      prompt("u1", null, "/code-review"),
      output("s1", "u1", "Line 3 has a bug."),
    ];
    claude.writeTranscript(id, review);
    expect(await read()).toEqual([
      ["/code-review", "Line 3 has a bug.", "completed"],
    ]);

    const cost = prompt("u3", "u2", "<command-name>/cost</command-name>");
    claude.writeTranscript(id, [
      ...review,
      prompt("u2", "s1", "Fix it"),
      cost,
      output("s2", "u3", "$1"),
    ]);
    expect((await read()).at(-1)).toEqual(["Fix it", "", "interrupted"]);

    // In a terminal, the command only starts there. Its answer follows later.
    claude.writeTranscript(id, [
      prompt("u1", null, "/code-review"),
      {
        ...output("s1", "u1", ""),
        content:
          "<local-command-stdout>Running in the background</local-command-stdout>\n<forked-skill-launch>{}</forked-skill-launch>",
      },
    ]);
    expect(await read()).toEqual([["/code-review", "", "interrupted"]]);
  });

  it("goes on before the point where the session was compacted", async () => {
    claude.writeTranscript(id, [
      prompt("u1", null, "One"),
      answer("a1", "u1", "First"),
      { ...entry("system", "b1", null, undefined), logicalParentUuid: "a1" },
      prompt("s1", "b1", "Summary of the session", { isCompactSummary: true }),
      prompt("u2", "s1", "Two"),
      answer("a2", "u2", "Second"),
    ]);
    expect((await read()).map(([text]) => text)).toEqual(["One", "Two"]);
  });

  it("does not bring up again what was compacted when the entry before is missing", async () => {
    const summary = { ...RUN, isCompactSummary: true };
    claude.writeTranscript(id, [
      ...inWindow("w1", null),
      {
        ...entry("system", "b1", null, undefined, RUN),
        logicalParentUuid: "x",
      },
      prompt("s1", "b1", "Summary of the session", summary),
      prompt("u1", "s1", "Two", RUN),
      answer("a1", "u1", "Second", "end_turn", RUN),
    ]);
    const history = await claude.adapter.readSession(id, { limit: 10 });
    expect(history!.turns.map((turn) => turn.id)).toEqual(["u1"]);
    expect(history!.beside).toBeUndefined();
  });

  it("finds a turn that lies megabytes before the end", async () => {
    const noise = { type: "file-history-snapshot", data: "x".repeat(700_000) };
    claude.writeTranscript(id, [
      prompt("u1", null, "One"),
      noise,
      answer("a1", "u1", "Größe: 1 µm"),
      ...Array.from({ length: 5 }, () => noise),
      prompt("u2", "a1", "Two"),
      noise,
      answer("a2", "u2", "Second"),
    ]);
    expect(await read()).toEqual([
      ["One", "Größe: 1 µm", "completed"],
      ["Two", "Second", "completed"],
    ]);
    expect(await read(1)).toEqual([["Two", "Second", "completed"]]);
  });
});

describe("listing sessions", () => {
  const line = (content: unknown, cwd: string, more = {}) => ({
    type: "user",
    uuid: randomUUID(),
    parentUuid: null,
    cwd,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role: "user", content },
    ...more,
  });
  const write = (
    entries: Record<string, unknown>[],
    options?: { folder?: string; modified?: Date },
  ) => {
    const id = randomUUID();
    claude.writeTranscript(id, entries, options);
    return id;
  };
  const list = async (query: { project?: string; text?: string } = {}) =>
    (await claude.adapter.listSessions({ limit: 20, ...query })).sessions;

  it("finds the best title", async () => {
    const { cwd } = claude;
    const first = line("Fix the\n  login", cwd);
    const aiTitle = (title: string) => ({ type: "ai-title", aiTitle: title });
    const ids = [
      write([
        first,
        aiTitle("Login"),
        { type: "custom-title", customTitle: "Mine" },
      ]),
      write([first, aiTitle("Old"), aiTitle("Login")]),
      write([
        line("<command-name>/clear</command-name>", cwd),
        line("Remember this", cwd, { isMeta: true }),
        line("<system-reminder>Note</system-reminder>", cwd),
        first,
      ]),
    ];
    const sessions = await list();
    const titles = new Map(
      sessions.map((session) => [session.nativeSessionId, session.title]),
    );
    expect(ids.map((id) => titles.get(id))).toEqual([
      "Mine",
      "Login",
      "Fix the login",
    ]);
  });

  it("leaves out files that are no conversation of the human", async () => {
    const { cwd } = claude;
    write([{ type: "custom-title", customTitle: "Opened and closed" }]);
    write([line("<command-name>/clear</command-name>", cwd)]);
    write([line("Instructions for a subagent", cwd, { isSidechain: true })]);
    claude.writeTranscript("agent-a1b2c3", [line("Instructions", cwd)]);
    expect(await list()).toEqual([]);
  });

  it("reads how a session began, however long the first message is", async () => {
    const data = "A".repeat(1_500_000);
    const source = { type: "base64", media_type: "image/png", data };
    const question = { type: "text", text: "What is wrong here?" };
    const inWeb = join(claude.cwd, "web");
    const nativeSessionId = write([
      { type: "file-history-snapshot", snapshot: { messageId: "u1" } },
      line([{ type: "image", source }, question], claude.cwd),
      // From here on, Claude Code was in another folder.
      line("x".repeat(300_000), inWeb),
      line("And now?", inWeb),
    ]);
    expect(await list()).toMatchObject([
      {
        nativeSessionId,
        title: "What is wrong here?",
        project: { path: claude.cwd },
      },
    ]);
  });

  it("reads the directory of a session from the file, not from the folder", async () => {
    const folder = "C--Users-dev-my-app";
    const id = write(
      [
        line("Hello", "C:\\Users\\dev\\my app"),
        line("Later", "C:\\Users\\dev"),
      ],
      {
        folder,
      },
    );
    write([line("Hello", "C:\\Users\\dev\\my-app")], { folder });

    const wanted = [{ nativeSessionId: id }];
    expect(await list({ project: "My App" })).toMatchObject(wanted);
    expect(await list({ project: "c:/users/dev/my app/" })).toMatchObject(
      wanted,
    );
    expect((await list({ project: "my app" }))[0].project).toEqual({
      name: "my app",
      path: "C:\\Users\\dev\\my app",
    });
    expect(await list({ project: "app" })).toEqual([]);

    const root = write([line("Hello", "C:\\")], { folder: "C--" });
    expect(await list({ project: "C:\\" })).toMatchObject([
      { nativeSessionId: root },
    ]);
  });

  it("searches what was said, not what tools printed", async () => {
    const { cwd } = claude;
    const text = `${"Before. ".repeat(40)}The "blue" key\\lock opens it.${" After.".repeat(40)}`;
    const id = write([line("Hello", cwd), line(text, cwd)]);
    const result = [{ type: "tool_result", content: "The green key" }];
    write([
      line("Something else", cwd),
      { ...line("", cwd), message: { role: "user", content: result } },
      {
        type: "api-request",
        messages: [{ role: "user", content: "The green key" }],
      },
    ]);

    const [found] = await list({ text: 'the "BLUE" key\\lock' });
    expect(found.nativeSessionId).toBe(id);
    expect(found.snippet).toMatch(/^….*The "blue" key\\lock opens it\..*…$/);
    expect(found.snippet!.length).toBeLessThan(250);
    expect(await list({ text: "green key" })).toEqual([]);
  });

  it("only looks at the names when the time for a search is up", async () => {
    await claude.dispose();
    await setUp({ timing: { searchMs: 0 } });
    const { cwd } = claude;
    const old = new Date(Date.now() - 60_000);
    const megabytes = {
      type: "file-history-snapshot",
      data: "x".repeat(2_000_000),
    };
    write([line("Hello", cwd), line("The needle", cwd), megabytes], {
      modified: old,
    });
    const recent = write([line("Hello", cwd), line("A needle", cwd)]);
    for (let count = 0; count < 40; count++) {
      write([line("Hello", cwd), line("One needle more", cwd)], {
        modified: new Date(old.getTime() - 1_000),
      });
    }
    const oldest = write([line("Needle in the title", cwd)], {
      modified: new Date(old.getTime() - 2_000),
    });

    const page = await claude.adapter.listSessions({
      text: "needle",
      limit: 60,
    });
    const found = page.sessions.map((session) => session.nativeSessionId);
    expect([found[0], found.at(-1)]).toEqual([recent, oldest]);
    expect(found.length).toBeLessThan(40);
    expect(page.truncated).toBe(true);
  });
});

/** Does nothing until it is stopped. */
const PROGRAM = "setInterval(() => {}, 1000)";

/** A turn without an answer, whose process is not there. */
function lostTurn() {
  const [sessionId, promptId] = [randomUUID(), randomUUID()];
  const message = { role: "user", content: "Review the design" };
  claude.writeTranscript(sessionId, [
    { type: "user", uuid: promptId, message, cwd: claude.cwd },
  ]);
  return { sessionId, promptId };
}

describe("a run that Porta lost", () => {
  const command = (uuid: string, parent: string, command: string, more = {}) =>
    entry(
      "assistant",
      uuid,
      parent,
      {
        content: [
          { type: "tool_use", id: uuid, name: "Bash", input: { command } },
        ],
        stop_reason: "tool_use",
      },
      more,
    );
  const resultOf = (uuid: string, parent: string, content: string) =>
    prompt(uuid, parent, [
      { type: "tool_result", tool_use_id: parent, content },
    ]);
  const promptArrives = () =>
    expect.poll(() => claude.prompts(), { timeout: 5_000 }).toHaveLength(1);
  const recover = (nativeSessionId: string, promptId: string) => {
    const recorder = new RunRecorder();
    const run = claude.adapter.recoverRun(
      { runId: "run_1", nativeSessionId, promptId },
      recorder.listener,
    );
    return { run, recorder };
  };

  it("is followed while its process goes on", async () => {
    const [sessionId, promptId] = [randomUUID(), randomUUID()];
    claude.next({
      kind: "steps",
      steps: [
        { say: "Let me look." },
        // Nobody is left to answer this, which counts as a refusal.
        { use: "Bash", input: { command: "rm a.ts" }, ask: {} },
        { wait: 300 },
        { say: "It is still there." },
      ],
    });
    claude.startOrphan(["--session-id", sessionId], promptId);
    await promptArrives();

    const { run, recorder } = recover(sessionId, promptId);
    await expect(run.respond("any", { optionId: "allow" })).rejects.toThrow();
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "It is still there.",
    });
    expect(recorder.of("accepted")).toEqual([
      { type: "accepted", nativeTurnId: promptId },
    ]);
  });

  it("includes its work in the background", async () => {
    const [sessionId, promptId] = [randomUUID(), randomUUID()];
    const observed = join(claude.cwd, "observed");
    claude.next({
      kind: "steps",
      steps: [
        { use: "Bash", input: { command: "make" }, background: "b1" },
        { say: "Started it." },
        { endTurn: true, idle: true },
        { waitFor: observed },
        { finish: "b1" },
        { say: "It worked." },
      ],
    });
    claude.startOrphan(["--session-id", sessionId], promptId);
    await promptArrives();

    const { recorder } = recover(sessionId, promptId);
    // Process discovery, especially on Windows, can take longer than the
    // work itself. Keep it running until recovery has actually observed it.
    await recorder.until(() => recorder.of("activity")[0]);
    mkdirSync(observed);
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Started it.\n\nIt worked.",
    });
    const states = recorder.of("activity").map(({ item }) => item.status);
    expect(states).toEqual(["running", "done"]);
  });

  it("does not say how such work ended when the session does not tell", async () => {
    await setUp({ timing: { followUpMs: 20 } });
    const promptId = randomUUID();
    const { recorder: before } = await play(
      [
        { use: "Workflow", input: { description: "Build" }, background: "w1" },
        { say: "Started it." },
        { endTurn: true, idle: true },
        { finish: "w1", silently: true },
      ],
      { promptId },
    );
    expect(itemsOf(before)).toMatchObject([{ status: "done" }]);

    const [{ nativeSessionId }] = before.of("session");
    const { recorder } = recover(nativeSessionId, promptId);
    expect((await recorder.result()).status).toBe("completed");
    const states = recorder.of("activity").map(({ item }) => item.status);
    expect(states).toEqual(["running", undefined]);
  });

  it("can still be canceled", async () => {
    const [sessionId, promptId] = [randomUUID(), randomUUID()];
    claude.next({
      kind: "steps",
      steps: [
        { use: "Bash", input: { command: "make" }, error: "Exit code 2" },
        { use: "Bash", input: { command: "pnpm dev" }, hang: true },
      ],
    });
    const { pid } = claude.startOrphan(["--session-id", sessionId], promptId);
    await promptArrives();

    const { run, recorder } = recover(sessionId, promptId);
    const isAtWork = () => itemsOf(recorder)[1]?.status === "running";
    await recorder.until(() => isAtWork() || undefined);
    expect(recorder.of("finished")).toEqual([]);
    await run.cancel();
    expect(hasAliveSignal(pid!)).toBe(false);
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    expect(itemsOf(recorder)).toMatchObject([
      { command: "make", status: "failed" },
      { command: "pnpm dev", status: "canceled" },
    ]);
  });

  it("shows the same steps as before", async () => {
    const promptId = randomUUID();
    const file_path = join(claude.cwd, "a.ts");
    const report = { content: [{ type: "text", text: "Nothing to add." }] };
    claude.next({
      kind: "steps",
      steps: [
        { say: "Let me look." },
        { use: "ToolSearch", input: { query: "deploy" }, output: "" },
        { use: "AskUserQuestion", input: { questions: [] }, output: "" },
        { use: "Bash", input: { command: "ls" }, output: "a.ts" },
        { use: "Edit", input: { file_path, old_string: "1", new_string: "2" } },
        { use: "Bash", input: { command: "make" }, error: "Exit code 2\nNo." },
        { use: "Bash", input: { command: "rm a.ts" }, ask: {} },
        { say: "Then in the background." },
        { use: "Workflow", input: { description: "Build" }, background: "w1" },
        { say: "Started it." },
        { endTurn: true, idle: true },
        { wait: 50 },
        { finish: "w1" },
        { use: "Agent", input: { description: "Check" }, result: report },
        { say: "It is built." },
      ],
    });
    const { run, recorder: before } = start({ promptId });
    await run.respond((await before.approval()).id, { optionId: "deny" });
    await before.result();

    const [{ nativeSessionId }] = before.of("session");
    const { recorder } = recover(nativeSessionId, promptId);
    expect((await recorder.result()).text).toBe("Started it.\n\nIt is built.");
    // Under the same IDs, or the thread would show a step twice.
    expect([...stepsOf(recorder)]).toEqual([...stepsOf(before)]);
    const states = itemsOf(recorder).map(
      ({ kind, status }) => `${kind} ${status}`,
    );
    expect(states).toEqual([
      "agent_message done",
      "command done",
      "file_change done",
      "command failed",
      "command canceled",
      "agent_message done",
      "tool done",
      "subagent done",
    ]);
  });

  it("tells about a step only when it has changed", async () => {
    const { sessionId, promptId } = lostTurn();
    const program = claude.startProgram(PROGRAM, promptId);
    claude.openWindow({ sessionId, pid: program.pid, status: "busy", ...RUN });
    claude.addToTranscript(sessionId, command("a1", promptId, "make"));

    const { recorder } = recover(sessionId, promptId);
    await recorder.until(() => recorder.of("activity")[0]);
    await pause(200);
    claude.addToTranscript(sessionId, resultOf("r1", "a1", "Built"));
    await recorder.until(() => recorder.of("activity")[1]);
    claude.addToTranscript(sessionId, answer("a2", "r1", "It builds."));
    await pause(200);
    claude.closeWindow(program.pid);
    program.kill("SIGKILL");
    expect((await recorder.result()).text).toBe("It builds.");
    const states = recorder.of("activity").map(({ item }) => item.status);
    expect(states).toEqual(["running", "done"]);
  });

  it("says what was at work when Porta stopped", async () => {
    const promptId = randomUUID();
    const input = { command: "make" };
    claude.next({
      kind: "steps",
      steps: [{ use: "Bash", input, hang: true }],
    });
    const { recorder: before } = start({ promptId });
    await before.until(() => before.of("activity")[0]);
    await claude.restart();

    const [{ nativeSessionId }] = before.of("session");
    const { recorder } = recover(nativeSessionId, promptId);
    const interrupted = { status: "interrupted" };
    expect(await recorder.result()).toMatchObject(interrupted);
    expect(itemsOf(recorder)).toEqual([
      { kind: "command", ...input, ...interrupted },
    ]);
  });

  it("does not leave a step open when nobody works on it any more", async () => {
    const { sessionId, promptId } = lostTurn();
    claude.addToTranscript(sessionId, command("a1", promptId, "make"));
    const { recorder } = recover(sessionId, promptId);
    await recorder.result();
    expect(itemsOf(recorder)).toMatchObject([{ status: "interrupted" }]);
  });

  it("shows its steps from before the session was compacted", async () => {
    const { sessionId, promptId } = lostTurn();
    for (const each of [
      command("a1", promptId, "make"),
      resultOf("r1", "a1", "Built"),
      { ...entry("system", "b1", null, undefined), logicalParentUuid: "r1" },
      prompt("s1", "b1", "What was before", { isCompactSummary: true }),
      command("a2", "s1", "make install"),
      resultOf("r2", "a2", "Installed"),
      answer("a3", "r2", "Done."),
    ])
      claude.addToTranscript(sessionId, each);
    const { recorder } = recover(sessionId, promptId);
    expect((await recorder.result()).text).toBe("Done.");
    expect(itemsOf(recorder)).toMatchObject([
      { command: "make" },
      { command: "make install" },
    ]);
  });

  it("is over when somebody else went on with the session", async () => {
    const promptId = randomUUID();
    const { recorder: lost } = await play([{ say: "First answer." }], {
      promptId,
    });
    const nativeSessionId = lost.of("session")[0].nativeSessionId;
    await play([{ say: "Second answer." }], { nativeSessionId });
    claude.openWindow({
      sessionId: nativeSessionId,
      status: "busy",
      entrypoint: "sdk-cli",
    });

    const { recorder } = recover(nativeSessionId, promptId);
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "First answer.",
    });
  });

  it("is not over because a window went on after an earlier message", async () => {
    const [sessionId, promptId] = [newSessionInWindow(), randomUUID()];
    claude.next({
      kind: "steps",
      steps: [{ say: "Let me look." }, { wait: 500 }, { say: "All is well." }],
    });
    claude.startOrphan(["--resume", sessionId], promptId);
    await promptArrives();
    claude.addToTranscript(sessionId, prompt("w2", "w1-a", "And now?", WINDOW));

    const { recorder } = recover(sessionId, promptId);
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Let me look.\n\nAll is well.",
    });
  });

  it("is not over because a window was opened in the middle of it and went on", async () => {
    const [sessionId, promptId] = [randomUUID(), randomUUID()];
    claude.next({
      kind: "steps",
      steps: [
        { use: "Bash", input: { command: "make" }, output: "ok" },
        { wait: 500 },
        { say: "All is well." },
      ],
    });
    claude.startOrphan(["--session-id", sessionId], promptId);
    const newest = await vi.waitFor(() => {
      const entry = claude.readTranscript(sessionId).at(-1);
      expect(entry).toHaveProperty("toolUseResult");
      return entry!.uuid as string;
    }, 5_000);
    for (const entry of [
      ...inWindow("w1", newest),
      command("w2", "w1-a", "make clean", WINDOW),
    ])
      claude.addToTranscript(sessionId, entry);

    const { recorder } = recover(sessionId, promptId);
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "All is well.",
    });
    expect(itemsOf(recorder)).toMatchObject([{ command: "make" }]);
  });

  it("is found on the side that the human left in a window without having seen it", async () => {
    const [sessionId, promptId] = [newSessionInWindow(), randomUUID()];
    const steps = [{ say: "All is well." }];
    for (const entry of inWindow("w2", "w1-a"))
      claude.addToTranscript(sessionId, entry);
    await play(steps, { nativeSessionId: sessionId, promptId });
    for (const entry of [
      ...inWindow("w3", "w1-a"),
      { type: "last-prompt", leafUuid: "w3-a" },
    ])
      claude.addToTranscript(sessionId, entry);

    const { recorder } = recover(sessionId, promptId);
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "All is well.",
    });
  });

  it("does not wait forever for a process that left the session", async () => {
    await claude.dispose();
    await setUp({ timing: { haltMs: 100 } });
    const { sessionId, promptId } = lostTurn();
    // It goes on after its session is closed.
    const { pid } = claude.startProgram(PROGRAM, promptId);
    const entry = { sessionId, pid, status: "busy", entrypoint: "sdk-cli" };
    claude.openWindow(entry);

    const { recorder } = recover(sessionId, promptId);
    await recorder.until(() => recorder.of("accepted")[0]);
    claude.closeWindow(pid);
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "",
    });
  });

  describe("when another process works on the session", () => {
    const others = 60_000;
    /** "claude -p --resume", as the user's own scripts call it. */
    async function startScript(sessionId: string, prompt?: string) {
      const count = claude.prompts().length;
      claude.next({ kind: "steps", steps: [{ wait: others }] });
      const { pid } = claude.startScript(sessionId, prompt);
      await expect
        .poll(async () => {
          const [session] = (await claude.adapter.listSessions({ limit: 1 }))
            .sessions;
          return [session.activity, claude.prompts().length - count];
        })
        .toEqual(["running", prompt ? 1 : 0]);
      return pid!;
    }

    it("does not stop that one for a prompt that never arrived", async () => {
      const sessionId = await newSession();
      const pid = await startScript(sessionId, "The nightly report");
      const { run, recorder } = recover(sessionId, randomUUID());
      await run.cancel();
      expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
      expect(hasAliveSignal(pid)).toBe(true);
    });

    it("does not wait for that one, nor stop it, once its own is done", async () => {
      const promptId = randomUUID();
      const { recorder: lost } = await play([{ say: "Done." }], { promptId });
      const [{ nativeSessionId }] = lost.of("session");
      const pid = await startScript(nativeSessionId);
      const { run, recorder } = recover(nativeSessionId, promptId);
      await run.cancel();
      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "Done.",
      });
      expect(hasAliveSignal(pid)).toBe(true);
    });

    const { platform } = process;
    afterEach(() => {
      Object.defineProperty(process, "platform", { value: platform });
    });

    // Claude Code leaves its entry behind when it is killed.
    it.each(platform === "win32" ? ["win32"] : ["linux", "darwin"])(
      "does not stop a program that has got the ID of its process, on %s",
      async (system) => {
        const { sessionId, promptId } = lostTurn();
        const { pid } = claude.startProgram(PROGRAM, "--port=3000");
        claude.openWindow({
          sessionId,
          pid,
          status: "busy",
          entrypoint: "sdk-cli",
          procStart: "1",
        });
        Object.defineProperty(process, "platform", { value: system });
        const { run, recorder } = recover(sessionId, promptId);
        await run.cancel();
        expect(await recorder.result()).toEqual({
          status: "canceled",
          text: "",
        });
        expect(hasAliveSignal(pid!)).toBe(true);
      },
    );

    // Windows tells the arguments whatever the title is.
    describe.skipIf(platform === "win32")("and shows only its title", () => {
      async function startProgram(sessionId: string, promptId: string) {
        const source = `process.title = "claude"; ${PROGRAM}`;
        const { pid } = claude.startProgram(source, promptId);
        claude.openWindow({ sessionId, pid, status: "busy", ...RUN });
        await expect
          .poll(() => commandLineOf(pid!), { timeout: 5_000 })
          .toBe("claude");
        return pid!;
      }

      it("says so when nobody can tell whose process it is", async () => {
        await claude.dispose();
        await setUp({ timing: { haltMs: 100 } });
        const { sessionId, promptId } = lostTurn();
        const pid = await startProgram(sessionId, promptId);
        const { run, recorder } = recover(sessionId, promptId);
        await run.cancel();
        expect(await recorder.result()).toEqual({
          status: "interrupted",
          text: "",
          error: stopUnconfirmed("Claude Code"),
        });
        expect(hasAliveSignal(pid)).toBe(true);
      });

      it("does not wait for it once it has gone on with another prompt", async () => {
        const promptId = randomUUID();
        const { recorder: lost } = await play([{ say: "Done." }], { promptId });
        const [{ nativeSessionId }] = lost.of("session");
        await play([{ say: "Also done." }], { nativeSessionId });
        await startProgram(nativeSessionId, randomUUID());
        const { recorder } = recover(nativeSessionId, promptId);
        expect(await recorder.result()).toEqual({
          status: "completed",
          text: "Done.",
        });
      });
    });
  });

  it("reports the error it ended with", async () => {
    const promptId = randomUUID();
    const { recorder: lost } = await play([{ fail: "Too much" }], { promptId });
    const { recorder } = recover(
      lost.of("session")[0].nativeSessionId,
      promptId,
    );
    expect(await recorder.result()).toMatchObject({
      status: "failed",
      error: { message: expect.stringContaining("Too much") },
    });
  });
});
