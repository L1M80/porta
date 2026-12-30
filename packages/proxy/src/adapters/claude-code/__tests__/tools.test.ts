/** The tools that Porta lends to Claude Code for one turn. */

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunRecorder } from "../../../testing/adapter-contract.js";
import type { RunRequest, RunTools } from "../../types.js";
import { ClaudeCodeAdapter } from "../adapter.js";
import { ClaudeHarness, type ClaudeHarnessOptions } from "./harness.js";

const LOOK = "mcp__porta_board__look";
const CHANGE = "mcp__porta_board__change";
const inputSchema = { type: "object" };

let claude: ClaudeHarness;

const setUp = async (options?: ClaudeHarnessOptions) => {
  await claude?.dispose();
  claude = new ClaudeHarness(options);
};

beforeEach(() => setUp());
afterEach(() => claude.dispose());

const toolsWith = (call: RunTools["call"] = async () => "Done.") => ({
  definitions: [
    { name: "look", description: "Looks.", inputSchema, readOnly: true },
    { name: "change", description: "Changes.", inputSchema },
  ],
  call: vi.fn(call),
});

/** Where Claude Code finds the tools, as long as it may use them. */
function serverOf(start = claude.starts().at(-1)!) {
  const option = "--mcp-config=";
  const file = start.args
    .find((arg) => arg.startsWith(option))
    ?.slice(option.length);
  if (!file) return undefined;
  const { mcpServers } = JSON.parse(readFileSync(file, "utf8"));
  return { file, ...mcpServers.porta_board };
}

const isGone = (url: string) =>
  fetch(url).then(
    () => false,
    () => true,
  );

/** Also looks what is left of the tools when the run reports its end. */
function start(
  tools: RunTools | undefined,
  steps: Record<string, unknown>[],
  overrides: Partial<RunRequest> = {},
) {
  claude.next({ kind: "steps", steps });
  const recorder = new RunRecorder();
  let server: ReturnType<typeof serverOf>;
  let isClean: Promise<boolean> | undefined;
  const run = claude.adapter.startRun(
    {
      runId: `run_${randomUUID()}`,
      cwd: claude.cwd,
      prompt: "Review the design",
      promptId: randomUUID(),
      access: "ask",
      ...overrides,
    },
    (event) => {
      if (event.type === "accepted") server = serverOf();
      if (event.type === "finished" && server)
        isClean = isGone(server.url).then(
          (gone) => gone && !existsSync(dirname(server.file)),
        );
      recorder.listener(event);
    },
    tools,
  );
  return {
    run,
    recorder,
    server: () => recorder.until(() => server),
    /** Waits for the end. */
    isClean: async () => {
      await recorder.result();
      return isClean;
    },
  };
}

describe("tools for one turn", () => {
  it("are used like those of any other server, and are gone after it", async () => {
    const tools = toolsWith(async (name, input) =>
      JSON.stringify([name, input]),
    );
    const { run, recorder, server, isClean } = start(tools, [
      { use: CHANGE, input: { note: "日本" }, ask: {} },
      { say: "I changed it." },
    ]);
    // The human decides, as Claude Code wants it for every server.
    const { id, subject, kind } = await recorder.approval();
    expect([kind, subject]).toEqual(["tool", "porta_board: change"]);
    expect(tools.call).not.toHaveBeenCalled();

    const { file, url, headers, ...more } = await server();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(more).toEqual({ type: "http", alwaysLoad: true });
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
    }

    await run.respond(id, { optionId: "allow" });
    expect(await recorder.result()).toMatchObject({
      status: "completed",
      text: "I changed it.",
    });
    expect(tools.call.mock.calls).toEqual([["change", { note: "日本" }]]);
    expect(claude.toolResults()).toEqual([
      { content: [{ type: "text", text: '["change",{"note":"日本"}]' }] },
    ]);
    expect(recorder.of("activity").at(-1)?.item).toMatchObject({
      kind: "tool",
      status: "done",
    });
    expect(await isClean()).toBe(true);

    // Only the file has ever had the token.
    const [, token] = headers.Authorization.split(" ");
    const { nativeSessionId } = recorder.of("session")[0];
    for (const written of [
      claude.starts(),
      claude.prompts(),
      claude.readTranscript(nativeSessionId),
      recorder.events,
    ])
      expect(JSON.stringify(written)).not.toContain(token);
  });

  it("come on top of the user's own servers, and only when there are any", async () => {
    await start(toolsWith(), [{ say: "One." }]).recorder.result();
    await start(undefined, [{ say: "Two." }]).recorder.result();
    const [first, second] = claude.starts();
    expect(first.args).not.toContain("--strict-mcp-config");
    expect(first.env).toContain("NO_PROXY");
    expect(second.args.join(" ")).not.toContain("mcp-config");
    const added = first.args.filter((arg) => arg.startsWith("--mcp-config="));
    expect(first.args).toHaveLength(second.args.length + added.length);
    if (!process.env.NO_PROXY) expect(second.env).not.toContain("NO_PROXY");
  });

  it("are new ones each time, also in the same session", async () => {
    const first = start(toolsWith(), [{ say: "One." }]);
    const before = await first.server();
    expect(await first.isClean()).toBe(true);
    const { nativeSessionId } = first.recorder.of("session")[0];

    const tools = toolsWith();
    const second = start(tools, [{ use: LOOK, input: {} }, { say: "Two." }], {
      nativeSessionId,
    });
    const after = await second.server();
    expect((await second.recorder.result()).text).toBe("Two.");
    expect(after.headers).not.toEqual(before.headers);
    expect(tools.call).toHaveBeenCalledTimes(1);
  });

  it("are not for a subagent, which gets the same servers", async () => {
    const tools = toolsWith();
    const { recorder } = start(tools, [
      {
        use: "Agent",
        input: { description: "Look", prompt: "Look at it" },
        subagent: "I look.",
        calls: [{ use: CHANGE, input: { by: "subagent" } }],
      },
      { use: CHANGE, input: { by: "agent" } },
      { say: "Done." },
    ]);
    expect((await recorder.result()).status).toBe("completed");
    expect(tools.call.mock.calls).toEqual([["change", { by: "agent" }]]);
    const refusal = expect.stringContaining("not a subagent");
    expect(claude.toolResults()).toMatchObject([
      { content: [{ text: refusal }], isError: true },
      { content: [{ text: "Done." }] },
    ]);
  });

  it("do not mind a call that comes before the line about it", async () => {
    const tools = toolsWith();
    const { recorder } = start(tools, [
      { use: CHANGE, input: {}, overtakes: true },
      { say: "Done." },
    ]);
    expect((await recorder.result()).status).toBe("completed");
    expect(tools.call).toHaveBeenCalledTimes(1);
    expect(claude.toolResults()).toEqual([
      { content: [{ type: "text", text: "Done." }] },
    ]);
  });

  it("tell the agent what went wrong, and it goes on", async () => {
    const tools = toolsWith(async () => {
      throw new Error("The task has changed.");
    });
    const { recorder } = start(tools, [
      { use: CHANGE, input: {} },
      { say: "Then I look again." },
    ]);
    expect((await recorder.result()).text).toBe("Then I look again.");
    expect(claude.toolResults()).toEqual([
      {
        content: [{ type: "text", text: "The task has changed." }],
        isError: true,
      },
    ]);
    expect(recorder.of("activity").at(-1)?.item.status).toBe("failed");
  });
});

describe("a turn without the tools it should have", () => {
  it("is done where an organization allows only its own servers", async () => {
    await setUp({ env: { FAKE_CLAUDE_MANAGED_MCP: "1" } });
    const tools = toolsWith();
    const { recorder } = start(tools, [{ say: "I did it without." }]);
    const result = await recorder.result();
    expect(result).toEqual({ status: "completed", text: "I did it without." });
    expect(claude.prompts()).toEqual(["Review the design"]);
    expect(recorder.of("accepted")).toHaveLength(1);
    expect(tools.call).not.toHaveBeenCalled();
  });

  it("still says why Claude Code does not start at all", async () => {
    const { recorder } = start(toolsWith(), [], { cwd: "/no/such/folder" });
    expect((await recorder.result()).error?.message).toContain("/no/such");

    const missing = new RunRecorder();
    new ClaudeCodeAdapter({ command: "porta-no-such-agent" }).startRun(
      {
        runId: "run_1",
        cwd: claude.cwd,
        prompt: "Hi",
        promptId: randomUUID(),
        access: "ask",
      },
      missing.listener,
      toolsWith(),
    );
    expect((await missing.result()).error).toMatchObject({
      code: "agent_unavailable",
    });
  });
});

describe("a turn that ends early", () => {
  /** Never answers by itself. */
  const slowTools = () => {
    let finish = (_: string) => {};
    const tools = toolsWith(() => new Promise((resolve) => (finish = resolve)));
    return { tools, finish: () => finish("Too late.") };
  };
  const working = [{ use: CHANGE, input: {} }, { say: "I changed it." }];

  it.each([
    ["the human stops it", "canceled", undefined],
    ["Porta stops", "interrupted", "server_stopped"],
  ])("takes them back when %s during a call", async (_, status, code) => {
    const { tools, finish } = slowTools();
    const { run, recorder, isClean } = start(tools, working);
    await vi.waitFor(() => expect(tools.call).toHaveBeenCalled());
    await (code ? claude.adapter.close() : run.cancel());
    const result = await recorder.result();
    expect([result.status, result.error?.code]).toEqual([status, code]);
    expect(await isClean()).toBe(true);
    finish();
    expect(tools.call).toHaveBeenCalledTimes(1);
  });

  it("takes them back at once, even if Claude Code takes long to stop", async () => {
    const { tools } = slowTools();
    const { run, recorder, server } = start(tools, working);
    await vi.waitFor(() => expect(tools.call).toHaveBeenCalled());
    const { url } = await server();
    const stopping = run.cancel();
    expect(await isGone(url)).toBe(true);
    await stopping;
    expect((await recorder.result()).status).toBe("canceled");
  });

  it("takes them back when Claude Code crashes", async () => {
    const { recorder, isClean } = start(toolsWith(), [
      { use: LOOK, input: {} },
      { say: "I am", then: "crash" },
    ]);
    // It had the prompt, so it must not get it again.
    expect((await recorder.result()).status).toBe("failed");
    expect(claude.starts()).toHaveLength(1);
    expect(await isClean()).toBe(true);
  });

  it("does not start Claude Code when it is stopped before that", async () => {
    const { run, recorder } = start(toolsWith(), [{ say: "Hi." }]);
    await run.cancel();
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    expect(claude.starts()).toEqual([]);
  });
});
