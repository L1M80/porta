import { EventEmitter, on, once } from "node:events";
import { createServer, type Server } from "node:http";
import { connect as connectSocket, type AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { conversationSignals } from "../signals.js";
import {
  handleUpgrades,
  refuseOtherPages,
  type UpgradeHandler,
} from "../upgrade.js";
import { createConversationSocket, readConversationRequest } from "../ws.js";

const { rpcForConversation } = vi.hoisted(() => ({ rpcForConversation: vi.fn() }));

vi.mock("../routing.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  rpcForConversation,
}));

describe("a request for the WebSocket of a conversation", () => {
  it("names the conversation", () => {
    const url = "/api/conversations/abc123/ws";
    expect(readConversationRequest({ url, headers: {} })).toEqual({
      cascadeId: "abc123",
    });
  });

  it("keeps the selected target", () => {
    const url = "/api/conversations/abc123/ws?targetApp=antigravity-ide";
    expect(readConversationRequest({ url, headers: {} })).toEqual({
      cascadeId: "abc123",
      targetApp: "antigravity-ide",
    });
  });

  it.each([
    ["", "antigravity", "antigravity"],
    ["", ["antigravity", "other"], "antigravity"],
    ["?targetApp=antigravity-ide", "antigravity", "antigravity-ide"],
  ])("takes the target from the URL %j before the header %j", (query, header, targetApp) => {
    expect(
      readConversationRequest({
        url: `/api/conversations/abc123/ws${query}`,
        headers: { "x-porta-target-app": header },
      }),
    ).toEqual({ cascadeId: "abc123", targetApp });
  });

  it("has a path of its own", () => {
    const url = "/api/conversations/abc123/stream";
    expect(readConversationRequest({ url, headers: {} })).toBeUndefined();
  });
});

describe("WS delivery", () => {
  const PATH = "/api/conversations/c-1/ws";
  const EVIL = "https://evil.example";
  const RUNNING = "CASCADE_RUN_STATUS_RUNNING";

  /** The conversation as the Language Server has it. */
  let conversation: { status: string; steps: unknown[] };
  let server: Server | undefined;
  let clients: WebSocket[];

  const userInput = (text: string) => ({
    type: "CORTEX_STEP_TYPE_USER_INPUT",
    userInput: { items: [{ text }] },
  });
  const userInputs = (count: number) =>
    Array.from({ length: count }, (_, index) => userInput(`${index}`));
  const announcement = {
    type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
    plannerResponse: {
      toolCalls: [{ name: "invoke_subagent", argumentsJson: '{"Role":"Reviewer"}' }],
    },
  };
  const marker = { type: "CORTEX_STEP_TYPE_INVOKE_SUBAGENT" };

  const conversations = () => [
    refuseOtherPages(({ origin }) => origin !== EVIL),
    createConversationSocket(),
  ];

  /** For requests that a WebSocket client would not send. */
  function rawUpgrade(path: string, ...headers: string[]): string {
    return [
      `GET ${path} HTTP/1.1`,
      "Host: porta",
      "Connection: Upgrade",
      "Upgrade: websocket",
      ...headers,
      "\r\n",
    ].join("\r\n");
  }

  async function listen(others: UpgradeHandler[] = []): Promise<number> {
    server = createServer();
    handleUpgrades(server, [...conversations(), ...others]);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return (server.address() as AddressInfo).port;
  }

  function open(port: number, path: string, options = {}): WebSocket {
    const client = new WebSocket(`ws://127.0.0.1:${port}${path}`, options);
    clients.push(client);
    return client;
  }

  async function connect(port: number, path = PATH, options = {}) {
    const client = open(port, path, options);
    const messages = on(client, "message");
    await once(client, "open");
    return {
      client,
      nextFrame: async (): Promise<Record<string, unknown>> => {
        const { value } = await messages.next();
        return JSON.parse(String(value[0]));
      },
      sync: (fromOffset: number) =>
        client.send(JSON.stringify({ type: "sync", fromOffset })),
    };
  }

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    clients = [];
    conversation = { status: "CASCADE_RUN_STATUS_IDLE", steps: [] };
    rpcForConversation
      .mockReset()
      .mockImplementation(
        async (method: string, _id: string, { stepOffset }: { stepOffset: number }) =>
          method === "GetCascadeTrajectory"
            ? {
                status: conversation.status,
                numTotalSteps: conversation.steps.length,
              }
            : { steps: conversation.steps.slice(stepOffset) },
      );
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const client of clients) client.terminate();
    await vi.waitFor(() =>
      expect(conversationSignals.listenerCount("activate")).toBe(0),
    );
    server?.close();
    vi.restoreAllMocks();
  });

  it("sends native steps to a client from before the contract", async () => {
    conversation = { status: RUNNING, steps: [userInput("Go"), { type: "NEW" }] };
    const { nextFrame } = await connect(await listen());

    expect(await nextFrame()).toEqual({ type: "ready", stepCount: 2 });
    expect(await nextFrame()).toEqual({ type: "status", running: true });
    expect(await nextFrame()).toEqual({
      type: "steps",
      offset: 0,
      steps: conversation.steps,
    });
  });

  it("sends items to a client that asks for the contract", async () => {
    conversation = { status: RUNNING, steps: [userInput("Go"), { type: "NEW" }] };
    const { nextFrame, sync } = await connect(await listen(), `${PATH}?contract=1`);

    expect(await nextFrame()).toEqual({
      type: "ready",
      contractVersion: 1,
      stepCount: 2,
    });
    expect(await nextFrame()).toEqual({ type: "status", running: true });
    sync(0);
    expect(await nextFrame()).toEqual({
      type: "items",
      offset: 0,
      items: [{ kind: "user_message", text: "Go" }, { kind: "hidden" }],
    });
  });

  it("sends only the items that have changed", async () => {
    conversation = { status: RUNNING, steps: userInputs(30) };
    const { client, nextFrame, sync } = await connect(
      await listen(),
      `${PATH}?contract=1`,
    );
    await nextFrame();
    await nextFrame();
    const looks = () =>
      rpcForConversation.mock.calls.filter(
        ([method]) => method === "GetCascadeTrajectorySteps",
      ).length;
    const twoMoreLooks = async () => {
      const before = looks();
      await vi.waitFor(() => expect(looks()).toBeGreaterThanOrEqual(before + 2));
    };

    // Porta waits until the client says what it has.
    await twoMoreLooks();
    sync(12);
    const first = await nextFrame();
    expect(first).toMatchObject({ type: "items", offset: 0 });
    expect(first.items).toHaveLength(30);

    await twoMoreLooks();
    conversation.steps[28] = userInput("changed");
    expect(await nextFrame()).toEqual({
      type: "items",
      offset: 28,
      items: [
        { kind: "user_message", text: "changed" },
        { kind: "user_message", text: "29" },
      ],
    });

    // An undo brings nothing new, but the end is somewhere else.
    conversation.steps.length = 25;
    expect(await nextFrame()).toEqual({
      type: "items",
      offset: 24,
      items: [{ kind: "user_message", text: "24" }],
    });

    // The client can ask for them again.
    sync(20);
    expect((await nextFrame()).items).toHaveLength(25);
    client.send(JSON.stringify({ type: "refresh" }));
    expect((await nextFrame()).items).toHaveLength(25);
  });

  it("shows with an earlier item that a new one took only the place of the last", async () => {
    const at = (second: number, text: string) => ({
      ...userInput(text),
      metadata: { createdAt: `2026-01-01T00:00:0${second}Z` },
    });
    conversation = {
      status: RUNNING,
      steps: [at(1, "1"), at(2, "2"), userInput("without a time"), at(3, "3")],
    };
    const { nextFrame, sync } = await connect(await listen(), `${PATH}?contract=1`);
    await nextFrame();
    await nextFrame();
    sync(0);
    await nextFrame();

    conversation.steps[3] = at(4, "edited");
    expect(await nextFrame()).toMatchObject({
      offset: 1,
      items: [{ text: "2" }, { text: "without a time" }, { text: "edited" }],
    });
    // The same item with another text needs no other one.
    conversation.steps[3] = at(4, "read in full");
    expect(await nextFrame()).toMatchObject({
      offset: 3,
      items: [{ text: "read in full" }],
    });
  });

  it("asks only the chosen app, also for the steps before a window", async () => {
    conversation = { status: RUNNING, steps: [announcement, marker, ...userInputs(19)] };
    const { nextFrame, sync } = await connect(
      await listen(),
      `${PATH}?contract=1&targetApp=antigravity-ide`,
    );
    await nextFrame();
    await nextFrame();
    sync(21);

    expect(await nextFrame()).toMatchObject({
      offset: 1,
      items: expect.arrayContaining([
        expect.objectContaining({ agents: [expect.objectContaining({ role: "Reviewer" })] }),
      ]),
    });
    for (const call of rpcForConversation.mock.calls) {
      expect(call[5]).toBe("antigravity-ide");
    }
  });

  it("keeps frames in order while one waits for the steps before it", async () => {
    conversation.steps = [...userInputs(9), announcement, marker, ...userInputs(19)];

    // The first window starts at the marker. The lookup before it is answered
    // only after another window was fetched.
    const answer = rpcForConversation.getMockImplementation()!;
    let windows = 0;
    let answerLookup = () => {};
    const lookup = new Promise<void>((resolve) => (answerLookup = resolve));
    rpcForConversation.mockImplementation(async (method, id, body) => {
      if (method === "GetCascadeTrajectorySteps") {
        if (body.stepOffset === 0) await lookup;
        else windows++;
      }
      return answer(method, id, body);
    });
    const { nextFrame, sync } = await connect(await listen(), `${PATH}?contract=1`);

    expect(await nextFrame()).toMatchObject({ type: "ready" });
    expect(await nextFrame()).toMatchObject({ type: "status" });
    sync(30);
    await vi.waitFor(() => expect(windows).toBe(1));
    conversation.steps.push(userInput("new"));
    sync(30);
    await vi.waitFor(() => expect(windows).toBe(2));
    answerLookup();
    const first = await nextFrame();
    expect(first).toMatchObject({ type: "items", offset: 10 });
    expect(first.items).toHaveLength(20);
    expect(first.items).toMatchObject([
      { kind: "subagent", agents: [{ role: "Reviewer" }] },
      ...userInputs(19).map(() => ({ kind: "user_message" })),
    ]);
    expect((await nextFrame()).items).toHaveLength(21);
  });

  it("answers sync and refresh, and ignores anything else", async () => {
    conversation.steps = ["a", "b", "c"].map(userInput);
    const { client, nextFrame } = await connect(await listen());
    expect(await nextFrame()).toEqual({ type: "ready", stepCount: 3 });
    expect(await nextFrame()).toEqual({ type: "status", running: false });

    for (const message of ["{", "null", "7", '{"type":"sync"}', '{"type":"other"}']) {
      client.send(message);
    }
    client.send(JSON.stringify({ type: "sync", fromOffset: 1 }));
    expect(await nextFrame()).toEqual({
      type: "steps",
      offset: 0,
      steps: conversation.steps,
    });

    client.send(JSON.stringify({ type: "refresh" }));
    expect(await nextFrame()).toEqual({ type: "status", running: true });
    expect(await nextFrame()).toEqual({
      type: "steps",
      offset: 0,
      steps: conversation.steps,
    });
  });

  it("stops following the conversation when the client leaves", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { client, nextFrame } = await connect(
      await listen(),
      "/api/conversations/0123456789/ws",
    );
    await nextFrame();
    expect(conversationSignals.listenerCount("activate")).toBe(1);
    expect(vi.getTimerCount()).toBe(1);

    client.close();
    await vi.waitFor(() =>
      expect(conversationSignals.listenerCount("activate")).toBe(0),
    );
    expect(vi.getTimerCount()).toBe(0);
    expect(vi.mocked(console.log).mock.calls).toEqual([
      ["[ws:01234567] connected"],
      ["[ws:01234567] ready stepCount=0 status=CASCADE_RUN_STATUS_IDLE"],
      ["[ws:01234567] closed"],
    ]);
  });

  it.each(["pong", "message"])(
    "keeps a client while it sends a %s after each ping, and drops it when it is silent",
    async (sign) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const ping = vi.spyOn(WebSocket.prototype, "ping");
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const { client, nextFrame } = await connect(await listen(), PATH, {
        autoPong: false,
      });
      await nextFrame();
      const closed = once(client, "close");

      for (let round = 1; round <= 3; round++) {
        vi.advanceTimersByTime(25_000);
        expect(ping).toHaveBeenCalledTimes(round);
        const received = once(ping.mock.contexts[0] as WebSocket, sign);
        if (sign === "pong") client.pong();
        else client.send("{}");
        await received;
      }
      expect(warn).not.toHaveBeenCalled();

      vi.advanceTimersByTime(50_000);
      await closed;
      expect(warn.mock.calls).toEqual([["[ws:c-1] heartbeat timeout"]]);
    },
  );

  it("offers other paths to the other handlers until one takes the socket", async () => {
    const offered: string[] = [];
    const sockets = new WebSocketServer({ noServer: true });
    const port = await listen([
      ({ url }) => {
        offered.push(`first ${url}`);
        return false;
      },
      (req, socket, head) => {
        offered.push(`second ${req.url}`);
        if (req.url !== "/api/other") return false;
        sockets.handleUpgrade(req, socket, head, (ws) => ws.send('"hello"'));
        return true;
      },
      ({ url }) => {
        offered.push(`third ${url}`);
        return false;
      },
    ]);

    const { nextFrame } = await connect(port, "/api/other");
    expect(await nextFrame()).toBe("hello");
    expect(offered).toEqual(["first /api/other", "second /api/other"]);

    offered.length = 0;
    await once(open(port, "/api/unknown"), "error");
    expect(offered).toEqual([
      "first /api/unknown",
      "second /api/unknown",
      "third /api/unknown",
    ]);
  });

  it("never offers a conversation socket, not even a refused one", async () => {
    const other = vi.fn(() => true);
    const port = await listen([other]);

    await connect(port);
    const refused = open(port, PATH, { origin: EVIL });
    const [error] = await once(refused, "error");

    expect(error.message).toContain("403");
    expect(other).not.toHaveBeenCalled();
  });

  it("lets go of a refused client that does not hang up", async () => {
    const port = await listen();
    const socket = connectSocket({ port, host: "127.0.0.1", allowHalfOpen: true });
    socket.write(rawUpgrade(PATH, `Origin: ${EVIL}`));
    await once(socket.resume(), "end");

    await vi.waitFor(async () => {
      const connections = await new Promise((resolve) =>
        server?.getConnections((_error, count) => resolve(count)),
      );
      expect(connections).toBe(0);
    });
    socket.destroy();
  });

  it("survives a request whose URL makes no sense", async () => {
    const other = vi.fn(() => false);
    const port = await listen([other]);

    const socket = connectSocket(port, "127.0.0.1");
    socket.write(rawUpgrade("//["));
    await once(socket, "close");

    expect(other).not.toHaveBeenCalled();
    expect(await (await connect(port)).nextFrame()).toMatchObject({ type: "ready" });
  });

  it("survives a client that breaks the protocol, and stops following for it", async () => {
    const port = await listen();
    const socket = connectSocket(port, "127.0.0.1");
    socket.write(
      rawUpgrade(
        PATH,
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      ),
    );
    await once(socket, "data");
    expect(conversationSignals.listenerCount("activate")).toBe(1);

    socket.write("This is no frame.");
    await vi.waitFor(() =>
      expect(conversationSignals.listenerCount("activate")).toBe(0),
    );
    expect(await (await connect(port)).nextFrame()).toMatchObject({ type: "ready" });
    socket.destroy();
  });

  it("survives a refused client that resets the connection", () => {
    const httpServer = new EventEmitter();
    handleUpgrades(httpServer, conversations());
    const socket = new PassThrough();
    httpServer.emit(
      "upgrade",
      { url: PATH, headers: { origin: EVIL } },
      socket,
      Buffer.alloc(0),
    );

    // Without a listener, this event would throw.
    socket.emit("error", new Error("write ECONNRESET"));
    expect(String(socket.read())).toContain("403 Forbidden");
  });

  it("does not take the server along when it cannot be read", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const httpServer = new EventEmitter();
    handleUpgrades(httpServer, [
      () => {
        throw new TypeError("Invalid URL");
      },
    ]);
    const socket = new PassThrough();
    const request = { url: PATH, headers: {} };
    httpServer.emit("upgrade", request, socket, Buffer.alloc(0));

    expect(socket.destroyed).toBe(true);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });
});
