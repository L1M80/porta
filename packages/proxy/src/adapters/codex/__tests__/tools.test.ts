/** The tools that Porta lends to Codex for one turn. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunRequest, RunTools } from "../../types.js";
import { ToolServer } from "../../mcp.js";
import type { CodexAdapter } from "../adapter.js";
import {
  command,
  FakeCodex,
  reply,
  script,
  start as startRun,
  until,
  type Script,
} from "./fake-codex.js";

const PATH = "mcp_servers.porta_board";
const inputSchema = { type: "object" };

let codex: FakeCodex;

beforeEach(() => {
  codex = new FakeCodex();
});

afterEach(() => codex.dispose());

const toolsWith = (call: RunTools["call"] = async () => "Done.") => ({
  definitions: [
    { name: "look", description: "Looks.", inputSchema, readOnly: true },
    { name: "change", description: "Changes.", inputSchema },
  ],
  call: vi.fn(call),
});

interface Server {
  url: string;
  http_headers: { Authorization: string };
}

/** Every server that Codex was told about, in order. */
const servers = (): Server[] =>
  codex.sent().flatMap(({ params }) => {
    const config = params?.config as Record<string, Server> | undefined;
    return config?.[PATH] ?? [];
  });

const isGone = (url: string) =>
  fetch(url).then(
    () => false,
    () => true,
  );

/** Also looks what is left of the tools when the run reports its end. */
function start(
  tools: RunTools | undefined,
  behavior: Script | ReturnType<typeof reply>,
  overrides: Partial<RunRequest> = {},
  adapter: CodexAdapter = codex.adapter(),
) {
  codex.next(behavior);
  let areGone: Promise<boolean[]> | undefined;
  const watched: Pick<CodexAdapter, "startRun"> = {
    startRun: (request, listener, lent) =>
      adapter.startRun(
        request,
        (event) => {
          if (event.type === "finished")
            areGone = Promise.all(servers().map(({ url }) => isGone(url)));
          listener(event);
        },
        lent,
      ),
  };
  const { run, recorder } = startRun(watched, codex, overrides, tools);
  return {
    run,
    recorder,
    /** Waits for the end. */
    isClean: async () => {
      await recorder.result();
      return (await areGone)?.every(Boolean);
    },
  };
}

const sessionOf = ({ recorder }: ReturnType<typeof start>) =>
  recorder.of("session")[0].nativeSessionId;

describe("tools for one turn", () => {
  it.each(["bind", "config"])(
    "continues without the optional server after %s failure",
    async (failure) => {
      const failed =
        failure === "bind"
          ? vi
              .spyOn(ToolServer, "start")
              .mockRejectedValueOnce(new Error("Cannot bind"))
          : undefined;
      try {
        const adapter = codex.adapter({
          env: { ...codex.env, FAKE_CODEX_REJECT_BOARD: "yes" },
        });
        const { recorder } = start(
          toolsWith(),
          script({ say: "Still here." }),
          {},
          adapter,
        );
        expect(await recorder.result()).toMatchObject({
          status: "completed",
          text: "Still here.",
        });
        expect(codex.sent("turn/start")).toHaveLength(1);
        expect(servers()).toHaveLength(failure === "bind" ? 0 : 1);
      } finally {
        failed?.mockRestore();
      }
    },
  );

  it("are used like those of any other server, and are gone after it", async () => {
    const tools = toolsWith(async (name, input) =>
      JSON.stringify([name, input]),
    );
    const { run, recorder, isClean } = start(
      tools,
      script(
        { use: "look" },
        { use: "change", input: { note: "日本" } },
        { say: "I changed it." },
      ),
    );
    // Codex itself asks before it uses a tool that does more than read.
    const { id, title, subject } = await recorder.approval();
    expect(title).toContain("porta_board");
    expect(subject).toBe("change");
    expect(tools.call.mock.calls).toEqual([["look", {}]]);

    await run.respond(id, { optionId: "allow" });
    expect(await recorder.result()).toMatchObject({
      status: "completed",
      text: "I changed it.",
    });
    expect(tools.call.mock.calls.slice(1)).toEqual([
      ["change", { note: "日本" }],
    ]);
    expect(codex.toolResults()).toEqual([
      { content: [{ type: "text", text: '["look",{}]' }] },
      { content: [{ type: "text", text: '["change",{"note":"日本"}]' }] },
    ]);
    expect(await isClean()).toBe(true);

    // Neither the model nor the reader gets to see the token.
    const [{ url, http_headers }] = servers();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const [, token] = http_headers.Authorization.split(" ");
    const history = await codex
      .adapter()
      .readSession(recorder.of("session")[0].nativeSessionId, { limit: 9 });
    for (const written of [codex.sent("turn/start"), recorder.events, history])
      expect(JSON.stringify(written)).not.toContain(token);
  });

  it("are not used when the human does not allow it", async () => {
    const tools = toolsWith();
    const { run, recorder } = start(
      tools,
      script({ use: "change" }, { say: "I left it." }),
    );
    const { id } = await recorder.approval();
    await run.respond(id, { optionId: "deny" });
    expect((await recorder.result()).text).toBe("I left it.");
    expect(tools.call).not.toHaveBeenCalled();
  });

  it("come with a session only when there are any, and nothing else does", async () => {
    const ordinary = start(undefined, reply("One."));
    await ordinary.recorder.result();
    const nativeSessionId = sessionOf(ordinary);
    await start(undefined, reply("Two."), { nativeSessionId }).isClean();
    await start(toolsWith(), reply("Three."), { nativeSessionId }).isClean();
    await start(undefined, reply("Four."), { nativeSessionId }).isClean();

    expect(codex.sent("thread/start")[0].params).toEqual({ cwd: codex.cwd });
    const resumed = codex.sent("thread/resume").map(({ params }) => params);
    const plain = { threadId: nativeSessionId, excludeTurns: true };
    expect(resumed).toEqual([
      plain,
      { ...plain, config: { [PATH]: servers()[0] } },
      plain,
    ]);
    const has = codex.started().map(({ env }) => env.includes("NO_PROXY"));
    if (!process.env.NO_PROXY) expect(has).toEqual([false, false, true, false]);
  });

  it("are new ones each time, also in the same session", async () => {
    const first = start(toolsWith(), reply("One."));
    await first.recorder.result();
    const tools = toolsWith();
    const behavior = script({ use: "look" }, { say: "Two." });
    const second = start(tools, behavior, {
      nativeSessionId: sessionOf(first),
    });
    expect((await second.recorder.result()).text).toBe("Two.");
    const [before, after] = servers();
    expect(after.http_headers).not.toEqual(before.http_headers);
    expect(tools.call).toHaveBeenCalledTimes(1);
  });

  it("are not for a subagent, which gets the same servers", async () => {
    const tools = toolsWith();
    const { recorder } = start(
      tools,
      script(
        { spawn: [{ use: "look", input: { by: "subagent" } }, { say: "Hm." }] },
        { use: "look", input: { by: "agent" } },
        { say: "Done." },
      ),
    );
    expect((await recorder.result()).status).toBe("completed");
    expect(tools.call.mock.calls).toEqual([["look", { by: "agent" }]]);
    const refusal = expect.stringContaining("not a subagent");
    expect(codex.toolResults()).toMatchObject([
      { content: [{ text: refusal }], isError: true },
      { content: [{ text: "Done." }] },
    ]);
  });
});

describe("a turn that ends early", () => {
  const working = script({ use: "look" }, { say: "I looked." });
  /** Never answers by itself. */
  const slowTools = () => {
    let finish = (_: string) => {};
    const tools = toolsWith(() => new Promise((resolve) => (finish = resolve)));
    return { tools, finish: () => finish("Too late.") };
  };

  it.each([
    ["the human stops it", "canceled", undefined],
    ["Porta stops", "interrupted", "server_stopped"],
  ])("takes them back when %s during a call", async (_, status, code) => {
    const adapter = codex.adapter();
    const { tools, finish } = slowTools();
    const { run, recorder, isClean } = start(tools, working, {}, adapter);
    await until(() => expect(tools.call).toHaveBeenCalled());
    await (code ? adapter.close() : run.cancel());
    const result = await recorder.result();
    expect([result.status, result.error?.code]).toEqual([status, code]);
    expect(await isClean()).toBe(true);
    finish();
    expect(tools.call).toHaveBeenCalledTimes(1);
  });

  it("takes them back at once, even if Codex takes long to stop", async () => {
    const { tools } = slowTools();
    const { run, recorder } = start(
      tools,
      script({ ignoreInterrupt: true }, { use: "look" }, { hang: true }),
      {},
      codex.adapter({ timing: { graceMs: 300 } }),
    );
    await until(() => expect(tools.call).toHaveBeenCalled());
    await run.cancel();
    expect(await isGone(servers()[0].url)).toBe(true);
    expect((await recorder.result()).status).toBe("canceled");
  });

  it("takes them back when Codex crashes or fails", async () => {
    for (const end of [{ crash: true }, { fail: "The model is busy." }]) {
      const { recorder, isClean } = start(toolsWith(), script(end));
      expect((await recorder.result()).status).toBe("failed");
      expect(await isClean()).toBe(true);
    }
    expect(servers()).toHaveLength(2);
  });

  it("takes them back when there is no such session", async () => {
    const nativeSessionId = "00000000-0000-4000-8000-000000000000";
    const { recorder, isClean } = start(toolsWith(), reply("Hi."), {
      nativeSessionId,
    });
    expect((await recorder.result()).error?.code).toBe("session_not_found");
    expect(await isClean()).toBe(true);
  });
});

describe("a session that another client has open", () => {
  const TIMING = { lookMs: 10, quietMs: 150 };
  const GO_ON = "test/goOn";
  let adapter: CodexAdapter;
  let nativeSessionId: string;

  beforeEach(async () => {
    adapter = codex.adapter({ timing: TIMING });
    ({ sessionId: nativeSessionId } = await codex.complete(
      adapter,
      reply("One."),
    ));
  });

  it("gets the prompt but no tools, and nothing waits for them", async () => {
    const window = await codex.window(nativeSessionId);
    const tools = toolsWith();
    const { recorder, isClean } = start(
      tools,
      script({ use: "look" }, { say: "From the window.", pauseUntil: GO_ON }),
      { nativeSessionId },
      adapter,
    );
    // The other window is at work, which can take as long as it wants.
    await recorder.until(() => recorder.of("accepted")[0]);
    const [refused] = servers();
    expect(await isGone(refused.url)).toBe(true);
    window.send(GO_ON);
    expect((await recorder.result()).text).toBe("From the window.");
    expect(codex.toolResults()).toEqual([undefined]);
    expect(tools.call).not.toHaveBeenCalled();
    expect(await isClean()).toBe(true);
  });

  it("gets new ones once it goes on here after all", async () => {
    const window = await codex.window(nativeSessionId);
    codex.next({ kind: "hang", partial: "Working" });
    await window.stop();
    const tools = toolsWith();
    const { recorder, isClean } = start(
      tools,
      script({ use: "look" }, { say: "I am back." }),
      { nativeSessionId },
      adapter,
    );
    await recorder.until(() => recorder.of("hint")[0]);
    await window.close();
    expect((await recorder.result()).text).toBe("I am back.");
    expect(tools.call).toHaveBeenCalledTimes(1);
    expect(servers().length).toBeGreaterThan(1);
    expect(await isClean()).toBe(true);
  });

  // Codex serves its shared server on a Unix socket.
  describe.skipIf(process.platform === "win32")("on the shared server", () => {
    beforeEach(() => codex.serve());

    it("goes on without tools, because Codex does not add any", async () => {
      const desktop = await codex.client({ shared: true });
      await desktop.connection.request("thread/resume", {
        threadId: nativeSessionId,
      });
      const tools = toolsWith();
      const { recorder, isClean } = start(
        tools,
        script({ use: "look" }, { say: "Without them." }),
        { nativeSessionId },
        adapter,
      );
      expect((await recorder.result()).text).toBe("Without them.");
      expect(codex.toolResults()).toEqual([undefined]);
      expect(tools.call).not.toHaveBeenCalled();
      expect(await isClean()).toBe(true);
    });

    it("uses them in a session of its own, which still closes at once", async () => {
      const tools = toolsWith();
      const { recorder, isClean } = start(
        tools,
        script({ use: "look" }, { item: command("ls") }, { say: "Done." }),
        {},
        adapter,
      );
      expect((await recorder.result()).text).toBe("Done.");
      expect(tools.call).toHaveBeenCalledTimes(1);
      expect(codex.sent("thread/start").at(-1)?.params?.config).toEqual({
        thread_unload_delay_secs: 0,
        [PATH]: servers()[0],
      });
      expect(await isClean()).toBe(true);
    });
  });
});
