import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT_VERSION } from "../../contract/version.js";
import { RunRecorder } from "../../testing/adapter-contract.js";
import { EnvironmentStore } from "../environment-store.js";
import {
  CLOSE_FAILED,
  CLOSE_MALFORMED,
  CLOSE_REPLACED,
  CONNECT_PATH,
  MAX_FRAME_BYTES,
} from "../link-protocol.js";
import type { LinkServerTiming } from "../link-server.js";
import {
  DrivenAgent,
  LinkLab,
  runRequest,
  waitFor,
  type Machine,
  type RawClient,
} from "./link-lab.js";

const hello = {
  type: "hello",
  version: CONTRACT_VERSION,
  instanceId: randomUUID(),
  agents: [
    {
      adapterId: "codex",
      name: "Codex",
      handle: "codex",
      capabilities: {
        newSessions: true,
        searchContent: true,
        accessLevels: [],
      },
    },
  ],
};

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe("LinkServer", () => {
  let lab: LinkLab;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.useRealTimers();
    await lab.close();
    vi.restoreAllMocks();
  });

  /** A machine whose program does only what the test says. */
  const connectByHand = async (
    timing?: Partial<LinkServerTiming>,
  ): Promise<{ laptop: Machine; client: RawClient }> => {
    lab = await LinkLab.open(timing);
    const laptop = await lab.addMachine("Laptop");
    const client = await lab.connectRaw(bearer(laptop.token)).opened();
    client.send(hello);
    await laptop.online();
    return { laptop, client };
  };

  describe("before the connection is open", () => {
    it.each([
      ["no token", {}],
      ["a token of nobody", bearer("x".repeat(43))],
      ["another scheme", { Authorization: "Basic eDp5" }],
    ])("refuses %s", async (_case, headers) => {
      lab = await LinkLab.open();
      await lab.addMachine("Laptop");
      const client = lab.connectRaw(headers as Record<string, string>);
      await client.closed();
      expect(client.refused).toBe(401);
    });

    it("refuses a token that was revoked", async () => {
      lab = await LinkLab.open();
      const laptop = await lab.addMachine("Laptop");
      lab.store.remove(laptop.id);
      const client = lab.connectRaw(bearer(laptop.token));
      await client.closed();
      expect(client.refused).toBe(401);
    });

    it("sends a machine away while nobody can say whether it is known", async () => {
      lab = await LinkLab.open();
      const laptop = await lab.addMachine("Laptop");
      writeFileSync(join(lab.folder, "environments.json"), "{");
      const client = lab.connectRaw(bearer(laptop.token));
      await client.closed();
      // After a 401 it would not come back.
      expect(client.refused).toBe(503);
      const nobody = lab.connectRaw({});
      await nobody.closed();
      expect(nobody.refused).toBe(401);
    });

    it("refuses a browser, even with a valid token", async () => {
      lab = await LinkLab.open();
      const laptop = await lab.addMachine("Laptop");
      const client = lab.connectRaw({
        ...bearer(laptop.token),
        Origin: "http://localhost:3070",
      });
      await client.closed();
      expect(client.refused).toBe(403);
    });

    it("leaves other paths to others", async () => {
      lab = await LinkLab.open();
      const laptop = await lab.addMachine("Laptop");
      const handleUpgrade = vi.spyOn(lab.links, "handleUpgrade");
      for (const path of [
        "/api/conversations/c1/ws",
        `${CONNECT_PATH}/x`,
        "//",
      ]) {
        await lab.connectRaw(bearer(laptop.token), path).closed();
      }
      await lab
        .connectRaw(bearer(laptop.token), `${CONNECT_PATH}?key=1`)
        .opened();
      const handled = handleUpgrade.mock.results.map(({ value }) => value);
      expect(handled).toEqual([false, false, false, true]);
    });
  });

  describe("when a machine introduces itself", () => {
    it("does not ask a connected older host for a model list", async () => {
      lab = await LinkLab.open();
      const laptop = await lab.addMachine("Laptop");
      const client = await lab.connectRaw(bearer(laptop.token)).opened();
      const [agent] = hello.agents;
      client.send({
        ...hello,
        agents: [
          {
            ...agent,
            capabilities: { ...agent.capabilities, accessLevels: true },
          },
        ],
      });
      await laptop.online();
      expect(await laptop.agent("codex").models()).toEqual({ models: [] });
      expect(laptop.connected).toBe(true);
    });

    it("takes the machine from the token, not from the message", async () => {
      lab = await LinkLab.open();
      const laptop = await lab.addMachine("Laptop");
      const desktop = await lab.addMachine("Desktop");
      const client = await lab.connectRaw(bearer(laptop.token)).opened();
      client.send({ ...hello, environmentId: desktop.id, id: desktop.id });
      await laptop.online();
      expect(desktop.connected).toBe(false);
    });

    it("tells another version its own and lets it go", async () => {
      lab = await LinkLab.open();
      const laptop = await lab.addMachine("Laptop");
      const client = await lab.connectRaw(bearer(laptop.token)).opened();
      client.send({
        type: "hello",
        version: CONTRACT_VERSION + 1,
        somethingNew: [],
      });
      expect(await client.message("welcome")).toEqual({
        type: "welcome",
        version: CONTRACT_VERSION,
      });
      await client.closed();
      expect(laptop.connected).toBe(false);
    });

    it("does not wait forever", async () => {
      lab = await LinkLab.open({ greetingMs: 20 });
      const laptop = await lab.addMachine("Laptop");
      const client = await lab.connectRaw(bearer(laptop.token)).opened();
      await client.closed();
      expect(laptop.connected).toBe(false);
    });

    it("lets a new connection replace the old one", async () => {
      const { laptop, client } = await connectByHand();
      const second = await lab.connectRaw(bearer(laptop.token)).opened();
      // The old one stays until the new one has shown that it works.
      expect(client.closeCode).toBeUndefined();
      const lost = expect(laptop.agent("codex").status()).rejects.toMatchObject(
        {
          code: "connection_lost",
        },
      );
      second.send(hello);
      expect(await client.closed()).toBe(CLOSE_REPLACED);
      await lost;
      expect(laptop.connected).toBe(true);

      const next = laptop.agent("codex").status();
      const call = await second.message("call");
      second.send({ type: "result", id: call.id, value: { state: "ready" } });
      expect(await next).toEqual({ state: "ready" });
    });

    it("keeps the old connection when the new one ends too early", async () => {
      const { laptop, client } = await connectByHand();
      const second = await lab.connectRaw(bearer(laptop.token)).opened();
      second.socket.close();
      await second.closed();

      const status = laptop.agent("codex").status();
      const call = await client.message("call");
      client.send({ type: "result", id: call.id, value: { state: "ready" } });
      expect(await status).toEqual({ state: "ready" });
    });
  });

  describe("when a machine misbehaves", () => {
    it.each([
      ["text that is not JSON", (client: RawClient) => client.socket.send("{")],
      [
        "bytes",
        (client: RawClient) => client.socket.send(Buffer.from([0xff, 0])),
      ],
      [
        "an unknown message",
        (client: RawClient) => client.send({ type: "constructor" }),
      ],
      ["a second greeting", (client: RawClient) => client.send(hello)],
      ["no message at all", (client: RawClient) => client.send(null)],
    ])("ends the connection after %s", async (_case, misbehave) => {
      const { laptop, client } = await connectByHand();
      misbehave(client);
      expect(await client.closed()).toBe(CLOSE_MALFORMED);
      await laptop.offline();
    });

    it("ends the connection after a frame that is too large", async () => {
      const { laptop, client } = await connectByHand();
      client.socket.send("x".repeat(MAX_FRAME_BYTES + 1));
      expect(await client.closed()).toBe(1009);
      await laptop.offline();
    });

    it("keeps a machine that is quiet, and gives up one that is gone", async () => {
      // Only the test moves the clock, so a slow computer changes nothing.
      vi.useFakeTimers({ toFake: ["Date"] });
      const { laptop, client } = await connectByHand({ heartbeatMs: 50 });
      for (let round = 0; round < 5; round++) {
        vi.setSystemTime(Date.now() + 40);
        await once(client.socket, "ping");
      }
      expect(laptop.connected).toBe(true);

      // Everything the machine sent has arrived. From now on it is silent.
      const answer = laptop.agent("codex").status();
      const { id } = await client.message("call");
      client.send({ type: "result", id, value: { state: "ready" } });
      await answer;
      client.socket.pause();
      vi.setSystemTime(Date.now() + 101);
      await laptop.offline();
    });

    it("does not wait for an answer forever, and ignores one that is late", async () => {
      const { laptop, client } = await connectByHand({ callMs: 20 });
      await expect(
        laptop.agent("codex").listSessions({ limit: 5 }),
      ).rejects.toMatchObject({
        code: "connection_lost",
        message: expect.stringContaining("Laptop did not answer in time"),
      });
      const { id } = await client.message("call");
      client.send({
        type: "result",
        id,
        value: { sessions: [], truncated: false },
      });

      const recorder = new RunRecorder();
      const request = runRequest();
      const { runId } = request;
      laptop.agent("codex").startRun(request, recorder.listener);
      const result = { status: "completed", text: "Still connected." } as const;
      client.send({
        type: "event",
        runId,
        event: { type: "finished", result },
      });
      expect(await recorder.result()).toEqual(result);
    });

    it("refuses an answer of the wrong shape without quoting it", async () => {
      const { laptop, client } = await connectByHand();
      const sessions = laptop.agent("codex").listSessions({ limit: 5 });
      const { id } = await client.message("call");
      client.send({
        type: "result",
        id,
        value: { sessions: [{ title: "secret" }] },
      });
      await expect(sessions).rejects.toThrow(
        /Laptop sent an answer that Porta cannot read/,
      );
      expect(laptop.connected).toBe(true);
      expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(
        "secret",
      );
    });

    it("skips an unreadable event and keeps the run", async () => {
      const { laptop, client } = await connectByHand();
      const recorder = new RunRecorder();
      const request = runRequest();
      laptop.agent("codex").startRun(request, recorder.listener);
      await client.message("start");
      const send = (event: unknown) =>
        client.send({ type: "event", runId: request.runId, event });
      send({ type: "activity", id: "c1", item: { kind: "command" } });
      send({ type: "draft", offset: 0, text: "Fine" });
      send({
        type: "finished",
        result: { status: "completed", text: "Fine." },
      });

      expect((await recorder.result()).text).toBe("Fine.");
      expect(recorder.events.map((event) => event.type)).toEqual([
        "draft",
        "finished",
      ]);
      expect(await client.message("confirm")).toEqual({
        type: "confirm",
        runId: request.runId,
      });
    });

    it("ends a run whose result it cannot read", async () => {
      const { laptop, client } = await connectByHand();
      const recorder = new RunRecorder();
      const request = runRequest();
      laptop.agent("codex").startRun(request, recorder.listener);
      const send = (event: unknown) =>
        client.send({ type: "event", runId: request.runId, event });
      send({ type: "draft", offset: 0, text: "Written so far" });
      send({ type: "finished", result: { status: "perfect", text: "" } });
      expect(await recorder.result()).toMatchObject({
        status: "interrupted",
        text: "Written so far",
        error: { message: expect.stringContaining("Laptop") },
      });
    });

    it("ends only its own connection when a message cannot be handled", async () => {
      const { laptop, client } = await connectByHand();
      const desktop = await lab.connectMachine("Desktop", [new DrivenAgent()]);
      const request = runRequest();
      laptop.agent("codex").startRun(request, ({ type }) => {
        if (type === "draft") throw new Error("It broke.");
      });
      const event = { type: "draft", offset: 0, text: "secret" };
      client.send({ type: "event", runId: request.runId, event });

      expect(await client.closed()).toBe(CLOSE_FAILED);
      await laptop.offline();
      expect(console.error).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("Could not handle a message from Laptop"),
        new Error("It broke."),
      );
      expect((await desktop.agent("scripted").status()).state).toBe("ready");
    });

    it("does not count as connected when something breaks as it arrives", async () => {
      lab = await LinkLab.open();
      const laptop = await lab.addMachine("Laptop");
      const unsubscribe = lab.links.onConnected(() => {
        throw new Error("It broke.");
      });
      const client = await lab.connectRaw(bearer(laptop.token)).opened();
      client.send(hello);
      expect(await client.closed()).toBe(CLOSE_FAILED);
      expect(laptop.connected).toBe(false);

      unsubscribe();
      const second = await lab.connectRaw(bearer(laptop.token)).opened();
      second.send(hello);
      await laptop.online();
    });

    it("cannot fill the memory with an answer that never ends", async () => {
      const { laptop, client } = await connectByHand();
      const recorder = new RunRecorder();
      const request = runRequest();
      const { runId } = request;
      laptop.agent("codex").startRun(request, recorder.listener);
      const text = "x".repeat(0.6 * MAX_FRAME_BYTES);
      for (const offset of [0, text.length]) {
        const event = { type: "draft", offset, text };
        client.send({ type: "event", runId, event });
      }

      expect(await recorder.result()).toEqual({
        status: "interrupted",
        text: "",
        error: {
          code: "agent_error",
          message: expect.stringContaining("Laptop sent more"),
        },
      });
      expect(recorder.of("draft")).toHaveLength(1);
      // The agent there should not go on either.
      expect(await client.message("call")).toMatchObject({
        method: "cancelRun",
        params: { runId },
      });
      expect(laptop.connected).toBe(true);
    });

    it("cannot touch a run of another machine", async () => {
      const { client } = await connectByHand();
      const agent = new DrivenAgent({ id: "codex" });
      const desktop = await lab.connectMachine("Desktop", [agent]);
      const recorder = new RunRecorder();
      const request = runRequest();
      desktop.agent("codex").startRun(request, recorder.listener);
      const turn = await agent.turn();
      client.send({
        type: "event",
        runId: request.runId,
        event: {
          type: "finished",
          result: { status: "completed", text: "Forged." },
        },
      });
      await lab.links.link(desktop.id)!.adapter("codex")!.status();
      turn.finish("Genuine.");
      expect((await recorder.result()).text).toBe("Genuine.");
    });
  });

  describe("with tools for an agent", () => {
    const definitions = [
      { name: "save", description: "Saves a note.", inputSchema: {} },
    ];

    const startWithTools = (machine: Machine) => {
      const recorder = new RunRecorder();
      const request = runRequest();
      const tools = { definitions, call: vi.fn(async () => "Saved.") };
      const run = machine
        .agent("codex")
        .startRun(request, recorder.listener, tools);
      return { run, recorder, request, runId: request.runId, tools };
    };

    let lastId = 0;
    /** What the server answers when the machine asks for a tool. */
    const use = async (client: RawClient, runId: string, name = "save") => {
      const id = ++lastId;
      client.send({ type: "tool", id, runId, name, input: {} });
      return waitFor(() => {
        const answer = client.received.find(
          (message) => message.type === "tool_result" && message.id === id,
        );
        expect(answer).toBeDefined();
        return answer!;
      });
    };

    it("still works with an older machine, which ignores them", async () => {
      const { laptop, client } = await connectByHand();
      const { request, runId, recorder } = startWithTools(laptop);
      expect(await client.message("start")).toEqual({
        type: "start",
        agent: "codex",
        request,
        tools: definitions,
      });
      const result = { status: "completed", text: "Without tools." } as const;
      const event = { type: "finished", result };
      client.send({ type: "event", runId, event });
      expect(await recorder.result()).toEqual(result);
    });

    it("does not let a machine choose the run or the tool", async () => {
      const { laptop, client } = await connectByHand();
      const agent = new DrivenAgent({ id: "codex" });
      const desktop = await lab.connectMachine("Desktop", [agent]);
      const own = startWithTools(laptop);
      const foreign = startWithTools(desktop);
      const bare = runRequest();
      laptop.agent("codex").startRun(bare, () => {});

      for (const [runId, name] of [
        [foreign.runId, "save"],
        [bare.runId, "save"],
        ["run_unknown", "save"],
        [own.runId, "delete"],
        [own.runId, "constructor"],
      ]) {
        expect(await use(client, runId, name)).toMatchObject({
          text: "This turn cannot use this tool.",
          isError: true,
        });
      }
      expect(foreign.tools.call).not.toHaveBeenCalled();
      expect(own.tools.call).not.toHaveBeenCalled();
      expect(await use(client, own.runId)).toMatchObject({ text: "Saved." });
      expect(laptop.connected).toBe(true);
    });

    type Started = ReturnType<typeof startWithTools> & {
      laptop: Machine;
      client: RawClient;
    };

    it.each([
      [
        "is over",
        async ({ client, runId }: Started) => {
          const result = { status: "completed", text: "" };
          const event = { type: "finished", result };
          client.send({ type: "event", runId, event });
        },
      ],
      [
        "was stopped",
        async ({ run }: Started) => {
          run.cancel().catch(() => {}); // Nobody confirms it.
        },
      ],
      [
        "is only looked up",
        async ({ laptop, request }: Started) => {
          const adapter = laptop.agent("codex");
          await adapter.close();
          adapter.recoverRun(request, () => {});
        },
      ],
    ])("refuses them once the run %s", async (_case, lose) => {
      const { laptop, client } = await connectByHand();
      const started = startWithTools(laptop);
      const { runId, tools } = started;
      expect(await use(client, runId)).toMatchObject({ text: "Saved." });
      await lose({ ...started, laptop, client });
      expect(await use(client, runId)).toMatchObject({ isError: true });
      expect(tools.call).toHaveBeenCalledOnce();
    });

    it.each([
      ["keeps them", "the same program", hello.instanceId, { text: "Saved." }],
      ["refuses them", "another program", randomUUID(), { isError: true }],
    ])("%s when %s comes back", async (_case, _program, instanceId, answer) => {
      const { laptop } = await connectByHand();
      const { runId } = startWithTools(laptop);
      const next = await lab.connectRaw(bearer(laptop.token)).opened();
      next.send({ ...hello, instanceId });
      expect(await use(next, runId)).toMatchObject(answer);
    });
  });

  it("drops the connection of a machine that is removed", async () => {
    const { laptop, client } = await connectByHand();
    const recorder = new RunRecorder();
    laptop.agent("codex").startRun(runRequest(), recorder.listener);
    expect(lab.store.remove(laptop.id)).toBe(true);
    await client.closed();
    expect(await recorder.result()).toMatchObject({
      status: "interrupted",
      error: {
        code: "connection_lost",
        message: expect.stringContaining("removed"),
      },
    });
    expect(lab.links.link(laptop.id)).toBeUndefined();
  });

  it.each([
    ["here", () => lab.store],
    [
      "by another server on the same folder",
      () => new EnvironmentStore(lab.folder),
    ],
  ])(
    "keeps out a machine that is removed %s while it connects",
    async (_case, store) => {
      lab = await LinkLab.open();
      const laptop = await lab.addMachine("Laptop");
      const connected = vi.fn();
      lab.links.onConnected(connected);
      const client = await lab.connectRaw(bearer(laptop.token)).opened();
      store().remove(laptop.id);
      client.send(hello);
      await client.closed();
      expect(connected).not.toHaveBeenCalled();
      expect(lab.links.link(laptop.id)).toBeUndefined();
    },
  );

  it("lets nobody in any more while it stops", async () => {
    const { laptop, client } = await connectByHand();
    const late = await lab.connectRaw(bearer(laptop.token)).opened();
    const connected = vi.fn();
    lab.links.onConnected(connected);
    connected.mockClear(); // It heard of the first connection.
    client.socket.pause(); // It never says goodbye, so stopping takes a moment.
    const stopped = lab.links.close();
    late.send(hello);
    await late.closed();
    await stopped;
    expect(connected).not.toHaveBeenCalled();
    expect(laptop.connected).toBe(false);
  });
});
