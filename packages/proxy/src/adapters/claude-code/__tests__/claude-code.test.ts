import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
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
) =>
  entry("assistant", uuid, parent, {
    content: [{ type: "text", text }],
    stop_reason,
  });
/** What a command printed that needs no model. */
const output = (uuid: string, parent: string, content: string) => ({
  ...entry("system", uuid, parent, undefined),
  subtype: "local_command",
  content: `<local-command-stdout>${content}</local-command-stdout>`,
});

/** The last state of every activity item, in the order they appeared. */
function itemsOf(recorder: RunRecorder): ActivityItem[] {
  return [
    ...new Map(
      recorder.of("activity").map(({ id, item }) => [id, item]),
    ).values(),
  ];
}

const labels = ({ options }: ApprovalRequest) =>
  options.map(({ label }) => label);

describe("starting Claude Code", () => {
  it("always says what the agent may do", async () => {
    const nativeSessionId = await newSession();
    await play([{ say: "Two." }], { nativeSessionId, access: "edit" });
    await play([{ say: "Three." }], {
      nativeSessionId,
      access: "ask",
      copy: true,
    });

    const options = claude
      .starts()
      .map(({ args }) => args.slice(args.indexOf("--permission-mode")));
    expect(options).toEqual([
      ["--permission-mode", "manual", "--session-id", nativeSessionId],
      ["--permission-mode", "acceptEdits", "--resume", nativeSessionId],
      [
        "--permission-mode",
        "manual",
        "--resume",
        nativeSessionId,
        "--fork-session",
        "--session-id",
        expect.not.stringContaining(nativeSessionId),
      ],
    ]);
  });

  it.each([
    "SendMessage",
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
    expect(itemsOf(recorder)).toMatchObject([
      { status: "failed", detail: expect.stringContaining("is disabled") },
    ]);
  });

  it("does not take requests from other sessions", async () => {
    const promptId = randomUUID();
    await play([{ say: "Hello." }], { promptId });
    const { args } = claude.starts()[0];
    expect(args).toContain(
      `--settings={"crossSessionInbound":"refuse","env":{"PORTA_PROMPT_ID":"${promptId}"}}`,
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

    for (const overrides of [{}, { nativeSessionId }]) {
      const result = await start(overrides).recorder.result();
      expect(result.status).toBe("failed");
      expect(result.error?.message).toContain(claude.cwd);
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
        summary: "Read `a.ts`",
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
      { kind: "tool", summary: "Read `a.ts`", status: "done" },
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
    expect(recorder.of("activity").map(({ item }) => item.status)).toEqual([
      "running",
      "done",
    ]);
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
    // Three messages with 150 and 7 tokens each, one of them by the subagent.
    expect(recorder.of("usage").at(-1)?.usage).toEqual({
      inputTokens: 450,
      outputTokens: 21,
      totalTokens: 471,
    });
  });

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
        description: "Edit a.ts",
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
        description: "Write a.ts",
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
      { category: "search", summary: "Searched for `` a`b **c** `` in `src`" },
      { category: "other", summary: "Used `tracker: add_note`" },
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

    expect(labels(approval)).toEqual(["Deny", "Allow for this turn", "Allow"]);
    expect(approval.detail).toBe(
      '"Allow for this turn" also covers Read(//work/**).',
    );
    expect(itemsOf(recorder)).toMatchObject([
      { kind: "command", status: "waiting" },
    ]);
    await run.respond(approval.id, { optionId: approval.options[1].id });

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

    expect(labels(approval)).toEqual(["Deny", "Allow"]);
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

  it("does not include a server, which would never end", async () => {
    const server = { command: "pnpm dev", run_in_background: true };
    const { recorder, result } = await play([
      { use: "Bash", input: server, background: "b1" },
      { say: "I started it with & instead." },
    ]);
    expect(result).toMatchObject({ status: "completed" });
    expect(itemsOf(recorder)).toMatchObject([
      { kind: "command", command: "pnpm dev", status: "failed" },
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
  it.each(["busy", "waiting"])(
    "is not continued while it is %s",
    async (status) => {
      const nativeSessionId = await newSession();
      claude.openWindow({ sessionId: nativeSessionId, status });

      const { recorder } = start({ nativeSessionId });
      expect((await recorder.result()).error).toMatchObject({
        code: "session_busy",
        message: expect.stringContaining("copy"),
      });
      expect(claude.prompts()).toHaveLength(1);

      const history = await claude.adapter.readSession(nativeSessionId, {
        limit: 1,
      });
      expect(history?.session).toMatchObject({
        activity: "running",
        openElsewhere: true,
      });
      const copy = await play([{ say: "In a copy." }], {
        nativeSessionId,
        copy: true,
      });
      expect(copy.result.text).toBe("In a copy.");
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

  it("is continued while it is idle, with a notice", async () => {
    const nativeSessionId = await newSession();
    claude.openWindow({ sessionId: nativeSessionId, status: "idle" });

    const { result } = await play([{ say: "Second answer." }], {
      nativeSessionId,
    });
    expect(result).toMatchObject({
      status: "completed",
      notice: expect.stringContaining("open in another Claude Code window"),
    });
  });

  it("does not count when its process is gone", async () => {
    const nativeSessionId = await newSession();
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
    const nativeSessionId = await newSession();
    claude.openWindow({
      sessionId: nativeSessionId,
      status: "idle",
      entrypoint: "sdk-cli",
    });
    const { result } = await play([{ say: "Second answer." }], {
      nativeSessionId,
    });
    expect(result).toEqual({ status: "completed", text: "Second answer." });
  });

  it("does not mean a run of Porta itself", async () => {
    claude.next({ kind: "hang", partial: "Working" });
    const { run, recorder } = start();
    await recorder.until(() => (recorder.draft() ? true : undefined));
    const { sessions } = await claude.adapter.listSessions({ limit: 1 });
    expect(sessions[0].activity).toBe("running");
    expect(sessions[0].openElsewhere).toBeUndefined();
    await run.cancel();
  });
});

describe("reading a session", () => {
  const id = randomUUID();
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
    claude.startOrphan(sessionId, promptId);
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
    claude.next({
      kind: "steps",
      steps: [
        { use: "Bash", input: { command: "make" }, background: "b1" },
        { say: "Started it." },
        { endTurn: true, idle: true },
        { wait: 300 },
        { finish: "b1" },
        { say: "It worked." },
      ],
    });
    claude.startOrphan(sessionId, promptId);
    await promptArrives();

    const { recorder } = recover(sessionId, promptId);
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Started it.\n\nIt worked.",
    });
  });

  it("can still be canceled", async () => {
    const [sessionId, promptId] = [randomUUID(), randomUUID()];
    const command = { use: "Bash", input: { command: "ls" }, output: "a.ts" };
    claude.next({ kind: "steps", steps: [command, { wait: 60_000 }] });
    const { pid } = claude.startOrphan(sessionId, promptId);
    await promptArrives();

    const { run, recorder } = recover(sessionId, promptId);
    await recorder.until(() => recorder.of("accepted")[0]);
    expect(recorder.of("finished")).toEqual([]);
    await run.cancel();
    expect(hasAliveSignal(pid!)).toBe(false);
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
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
    it.skipIf(platform === "win32")(
      "says so when nobody can tell whose process it is",
      async () => {
        await claude.dispose();
        await setUp({ timing: { haltMs: 100 } });
        const { sessionId, promptId } = lostTurn();
        const { pid } = claude.startProgram(
          `process.title = "claude"; ${PROGRAM}`,
          promptId,
        );
        claude.openWindow({
          sessionId,
          pid,
          status: "busy",
          entrypoint: "sdk-cli",
        });
        await expect
          .poll(() => commandLineOf(pid!), { timeout: 5_000 })
          .toBe("claude");
        const { run, recorder } = recover(sessionId, promptId);
        await run.cancel();
        expect(await recorder.result()).toEqual({
          status: "interrupted",
          text: "",
          error: stopUnconfirmed("Claude Code"),
        });
        expect(hasAliveSignal(pid!)).toBe(true);
      },
    );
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
