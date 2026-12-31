import { readFileSync, writeFileSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { CONTRACT_VERSION } from "../../contract/version.js";
import { RunRecorder } from "../../testing/adapter-contract.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import {
  EnvironmentHost,
  type EnvironmentHostOptions,
} from "../environment-host.js";
import { HostedAgents } from "../hosted-agents.js";
import {
  CLOSE_FAILED,
  CLOSE_MALFORMED,
  MAX_FRAME_BYTES,
} from "../link-protocol.js";
import { DrivenAgent, LinkLab, runRequest, waitFor } from "./link-lab.js";

const outputs = ["log", "info", "warn", "error", "debug"] as const;

/** Enough time for several attempts of a host that should make none. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

describe("EnvironmentHost", () => {
  const cleanUp: (() => Promise<unknown>)[] = [];
  let output: string[];

  beforeEach(() => {
    output = [];
    for (const name of outputs) {
      vi.spyOn(console, name).mockImplementation((...args) => {
        output.push(args.join(" "));
      });
    }
  });

  afterEach(async () => {
    for (const task of cleanUp.splice(0).reverse()) await task();
    vi.restoreAllMocks();
  });

  const openLab = async () => {
    const lab = await LinkLab.open();
    cleanUp.push(() => lab.close());
    return lab;
  };

  const startHost = (
    options: Partial<EnvironmentHostOptions> & { url: string },
  ) => {
    const gaveUp: string[] = [];
    const host = new EnvironmentHost({
      token: "a-token",
      adapters: [],
      onGiveUp: (message) => gaveUp.push(message),
      timing: { retryMs: 2, maxRetryMs: 20 },
      ...options,
    });
    cleanUp.push(() => host.close());
    host.start();
    return { host, gaveUp };
  };

  /** A server that says only what a test tells it to. */
  const openServer = async (version: number = CONTRACT_VERSION) => {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    const received: Record<string, unknown>[] = [];
    const closeCodes: number[] = [];
    let headers: IncomingHttpHeaders = {};
    let client: WebSocket | undefined;
    server.on("connection", (socket, request) => {
      ({ headers } = request);
      client = socket;
      socket.on("close", (code) => closeCodes.push(code));
      socket.on("message", (data) => {
        const message = JSON.parse(String(data)) as Record<string, unknown>;
        received.push(message);
        if (message.type === "hello") send({ type: "welcome", version });
      });
    });
    const send = (message: unknown) => client!.send(JSON.stringify(message));
    cleanUp.push(async () => {
      client?.terminate();
      server.close();
    });
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    return {
      url: `ws://127.0.0.1:${port}`,
      host: `127.0.0.1:${port}`,
      received,
      closeCodes,
      headers: () => headers,
      send,
      drop: () => client!.terminate(),
      message: (type: string, count = 1) =>
        waitFor(() => {
          const found = received.filter((message) => message.type === type);
          expect(found.length).toBeGreaterThanOrEqual(count);
          return found[count - 1];
        }),
    };
  };

  describe("when it cannot connect", () => {
    it("stops for good when the token is refused", async () => {
      const lab = await openLab();
      const laptop = await lab.addMachine("Laptop");
      lab.store.remove(laptop.id);
      laptop.start([]);
      await waitFor(() => expect(laptop.gaveUp).toHaveLength(1));
      expect(laptop.gaveUp[0]).toMatch(/does not accept this machine's token/);
      expect(laptop.gaveUp[0]).toContain("Add the machine again in Porta");
      await settle();
      expect(laptop.network.attempts).toHaveLength(1);
      expect(laptop.gaveUp).toHaveLength(1);
    });

    it("stops when its token is revoked while it is connected", async () => {
      const lab = await openLab();
      const laptop = await lab.connectMachine("Laptop", []);
      lab.store.remove(laptop.id);
      await waitFor(() => expect(laptop.gaveUp).toHaveLength(1));
      expect(laptop.gaveUp[0]).toMatch(/does not accept this machine's token/);
    });

    it("keeps trying when a gateway in front of the server refuses it", async () => {
      const lab = await openLab();
      const gateway = vi.spyOn(lab.links, "handleUpgrade");
      for (let refusal = 1; refusal <= 3; refusal++) {
        gateway.mockImplementationOnce((_request, socket) => {
          socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
          return true;
        });
      }
      const laptop = await lab.connectMachine("Laptop", []);
      expect(gateway).toHaveBeenCalledTimes(4);
      expect(laptop.gaveUp).toEqual([]);
      // The same problem again is no news.
      expect(output.filter((line) => line.includes("HTTP 401"))).toHaveLength(
        1,
      );
    });

    it("keeps trying while the server cannot read its list of machines", async () => {
      const lab = await openLab();
      const laptop = await lab.addMachine("Laptop");
      const file = join(lab.folder, "environments.json");
      const stored = readFileSync(file, "utf8");
      writeFileSync(file, "{");
      laptop.start([]);
      await waitFor(() =>
        expect(laptop.network.attempts.length).toBeGreaterThan(2),
      );
      expect(laptop.gaveUp).toEqual([]);
      writeFileSync(file, stored);
      await laptop.online();
    });

    it("waits longer after every failure, up to a limit", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0.999);
      const lab = await openLab();
      const laptop = await lab.addMachine("Laptop");
      const { attempts } = laptop.network;
      laptop.network.cut();
      laptop.start([], { retryMs: 5, maxRetryMs: 40 });
      await waitFor(() => expect(attempts.length).toBeGreaterThanOrEqual(10));
      laptop.network.restore();
      await laptop.online();

      const waits = attempts
        .slice(1)
        .map((time, index) => time - attempts[index]);
      for (const [index, atLeast] of [5, 10, 20, 40, 40, 40].entries()) {
        expect(waits[index]).toBeGreaterThan(atLeast - 2);
      }
      // Without a limit the shortest of these would take 160 ms.
      expect(Math.min(...waits.slice(5, 9))).toBeLessThan(160);
    });

    it.each([
      ["newer", CONTRACT_VERSION + 1, () => "this machine"],
      ["older", CONTRACT_VERSION - 1, (host: string) => host],
    ])(
      "says what to update when the server is %s",
      async (_case, version, older) => {
        const server = await openServer(version);
        const { gaveUp } = startHost({ url: server.url });
        await waitFor(() => expect(gaveUp).toHaveLength(1));
        expect(gaveUp[0]).toContain("different versions of Porta");
        expect(gaveUp[0]).toContain(`Update Porta on ${older(server.host)},`);
        await settle();
        expect(server.received).toHaveLength(1);
      },
    );

    it("leaves the place to another program with the same token", async () => {
      const lab = await openLab();
      const laptop = await lab.connectMachine("Laptop", []);
      const first = laptop.host;
      laptop.start([new ScriptedAdapter()]);
      await waitFor(() => expect(laptop.gaveUp).toHaveLength(1));
      expect(laptop.gaveUp[0]).toMatch(/Another program connected/);
      await settle();
      expect((await laptop.agent("scripted").status()).state).toBe("ready");
      await first.close();
      expect(laptop.connected).toBe(true);
    });

    it("explains a token that was not copied whole", () => {
      const start = () =>
        startHost({ url: "http://127.0.0.1:1", token: "secret token" });
      expect(start).toThrow(/Copy the whole token/);
      expect(start).not.toThrow(/secret/);
    });
  });

  it("comes back when the server disappears without a word", async () => {
    const lab = await openLab();
    const laptop = await lab.connectMachine("Laptop", [], {
      heartbeatMs: 20,
      greetingMs: 50,
    });
    laptop.network.losesOrders = true;
    // The second attempt gets no answer either.
    await waitFor(() =>
      expect(laptop.network.attempts.length).toBeGreaterThan(2),
    );
    laptop.network.restore();
    await laptop.online();
    expect(output.join("\n")).toMatch(/Lost the connection to 127\.0\.0\.1/);
  });

  it("reports every loss and every return", async () => {
    const lab = await openLab();
    const { network } = await lab.connectMachine("Laptop", []);
    const count = (text: string) =>
      output.filter((line) => line.includes(text)).length;
    for (let round = 1; round <= 2; round++) {
      await waitFor(() => expect(count("Connected to")).toBe(round));
      network.cut();
      network.restore();
      await waitFor(() => expect(count("Lost the connection")).toBe(round));
    }
  });

  it("sends the headers that a gateway needs, but no origin", async () => {
    const server = await openServer();
    startHost({
      url: server.url,
      headers: { "CF-Access-Client-Id": "id", Authorization: "Basic eDp5" },
    });
    await server.message("hello");
    expect(server.headers()).toMatchObject({
      "cf-access-client-id": "id",
      authorization: "Bearer a-token",
    });
    expect(server.headers().origin).toBeUndefined();
  });

  it("never prints a token", async () => {
    const lab = await openLab();
    const laptop = await lab.addMachine("Laptop");
    const { gaveUp } = startHost({
      url: `ws://127.0.0.1:${laptop.network.port}/?access_token=for-the-gateway`,
      token: laptop.token,
    });
    await laptop.online();
    laptop.network.cut();
    await laptop.offline();
    await waitFor(() =>
      expect(output.join("\n")).toContain("Could not connect"),
    );
    laptop.network.restore();
    await laptop.online();
    lab.store.remove(laptop.id);
    await waitFor(() => expect(gaveUp).toHaveLength(1));

    const printed = [...output, ...gaveUp].join("\n");
    expect(printed).toContain("Connected to 127.0.0.1");
    expect(printed).toContain("Laptop disconnected");
    expect(printed).not.toContain(laptop.token);
    expect(printed).not.toContain("for-the-gateway");
  });

  describe("when it stops", () => {
    it("leaves first, so nobody takes its end for a canceled run", async () => {
      const lab = await openLab();
      const agent = new DrivenAgent();
      const laptop = await lab.connectMachine("Laptop", [agent]);
      const recorder = new RunRecorder();
      laptop.agent("scripted").startRun(runRequest(), recorder.listener);
      const turn = await agent.turn();
      await recorder.until(() => recorder.of("accepted")[0]);

      await laptop.host.close();
      await laptop.offline();
      expect(turn.signal.aborted).toBe(true);
      expect(recorder.of("finished")).toEqual([]);
      await settle();
      expect(laptop.network.attempts).toHaveLength(1);
    });

    it("cancels nothing that goes on without it", async () => {
      const lab = await openLab();
      const agent = new DrivenAgent();
      vi.spyOn(agent, "close").mockResolvedValueOnce();
      const laptop = await lab.connectMachine("Laptop", [agent]);
      laptop
        .agent("scripted")
        .startRun(runRequest(), new RunRecorder().listener);
      const turn = await agent.turn();
      await laptop.host.close();
      expect(agent.close).toHaveBeenCalledOnce();
      expect(turn.signal.aborted).toBe(false);
    });

    it("stops while it waits for the next attempt", async () => {
      const lab = await openLab();
      const laptop = await lab.addMachine("Laptop");
      laptop.network.cut();
      laptop.start([]);
      await waitFor(() =>
        expect(laptop.network.attempts.length).toBeGreaterThan(1),
      );
      await laptop.host.close();
      const { length } = laptop.network.attempts;
      await settle();
      expect(laptop.network.attempts).toHaveLength(length);
    });
  });

  describe("what a server can ask for", () => {
    const connect = async () => {
      const server = await openServer();
      const agent = new DrivenAgent();
      startHost({ url: server.url, adapters: [agent] });
      await server.message("hello");
      return { server, agent };
    };

    it("starts a run once, however often it is told to", async () => {
      const { server, agent } = await connect();
      const order = { type: "start", agent: "scripted", request: runRequest() };
      server.send(order);
      server.send(order);
      const turn = await agent.turn();
      turn.write("Working");
      server.drop();
      await server.message("hello", 2);
      server.send(order);
      await waitFor(() =>
        expect(server.received.at(-1)).toMatchObject({
          event: { type: "draft", offset: 0, text: "Working" },
        }),
      );
      expect(agent.started).toHaveLength(1);
    });

    it("forgets a run only when it is over and the server knows it", async () => {
      const { server, agent } = await connect();
      const request = runRequest();
      const { runId } = request;
      const order = { type: "start", agent: "scripted", request };
      server.send(order);
      const turn = await agent.turn();
      server.send({ type: "confirm", runId });
      server.send(order);
      server.send({ type: "call", id: 1, agent: "scripted", method: "status" });
      await server.message("result");
      expect(agent.started).toHaveLength(1);

      turn.finish("Done.");
      await waitFor(() =>
        expect(server.received.at(-1)).toMatchObject({
          event: { type: "finished" },
        }),
      );
      server.send({ type: "confirm", runId });
      const params = { runId };
      server.send({
        type: "call",
        id: 2,
        agent: "scripted",
        method: "cancelRun",
        params,
      });
      expect(await server.message("error")).toMatchObject({
        id: 2,
        error: { message: expect.stringContaining("does not know this run") },
      });
    });

    it("gives no tools back to a run that was looked up", async () => {
      const { server, agent } = await connect();
      const request = runRequest();
      const { runId, promptId } = request;
      const definition = { name: "save", description: "", inputSchema: {} };
      const start = {
        type: "start",
        agent: "scripted",
        request,
        tools: [definition],
      };
      server.send(start);
      const { tools } = await agent.turn();
      const answer = tools!.call("save", { title: "One" });
      const call = await server.message("tool");
      expect(call).toEqual({
        type: "tool",
        id: expect.any(Number),
        runId,
        name: "save",
        input: { title: "One" },
      });
      server.send({ type: "tool_result", id: call.id, text: "Saved." });
      expect(await answer).toBe("Saved.");

      const recover = { runId, promptId };
      server.send({ type: "recover", agent: "scripted", request: recover });
      server.send(start);
      server.send({ type: "call", id: 1, agent: "scripted", method: "status" });
      await server.message("result");
      await expect(tools!.call("save", {})).rejects.toThrow("any more");
      expect(server.received.filter(({ type }) => type === "tool")).toEqual([
        call,
      ]);
      expect(agent.started).toHaveLength(1);
    });

    it("comes back when it could not handle a message", async () => {
      const { server, agent } = await connect();
      vi.spyOn(HostedAgents.prototype, "receive").mockImplementationOnce(() => {
        throw new Error("It broke.");
      });
      const order = { type: "start", agent: "scripted", request: runRequest() };
      server.send(order);
      await server.message("hello", 2);
      expect(server.closeCodes).toEqual([CLOSE_FAILED]);
      expect(output.join("\n")).toMatch(/Could not handle a message.*It broke/);
      server.send(order);
      await agent.turn();
    });

    it("takes on no more runs than anybody could have open", async () => {
      const { server, agent } = await connect();
      const start = () => {
        const request = runRequest();
        server.send({ type: "start", agent: "scripted", request });
        return request.runId;
      };
      for (let count = 1; count <= 1_000; count++) start();
      const runId = start();
      const refusal = await waitFor(() => {
        const found = server.received.find(
          (message) => message.runId === runId,
        );
        expect(found).toBeDefined();
        return found;
      });
      expect(refusal).toMatchObject({
        event: {
          type: "finished",
          result: {
            status: "failed",
            error: { message: expect.stringContaining("Too many turns") },
          },
        },
      });
      expect(agent.started).toHaveLength(1_000);
    });

    it.each([
      ["access that Porta does not know", { access: "everything" }],
      ["a prompt that is no text", { prompt: { text: "x" } }],
    ])("does not run an agent with %s", async (_case, wrong) => {
      const { server, agent } = await connect();
      const request = { ...runRequest(), ...wrong };
      server.send({ type: "start", agent: "scripted", request });
      await waitFor(() => expect(server.closeCodes).toEqual([CLOSE_MALFORMED]));
      expect(agent.started).toEqual([]);
    });

    it("refuses agents and requests it does not have", async () => {
      const { server } = await connect();
      const request = runRequest();
      server.send({ type: "start", agent: "other", request });
      expect(await server.message("event")).toMatchObject({
        runId: request.runId,
        event: { type: "finished", result: { status: "failed" } },
      });
      server.send({ type: "call", id: 1, agent: "other", method: "status" });
      server.send({
        type: "call",
        id: 2,
        agent: "scripted",
        method: "listSessions",
      });
      expect(await server.message("error", 2)).toMatchObject({
        id: 2,
        error: { code: "agent_error" },
      });
      expect(server.closeCodes).toEqual([]);
    });
  });

  describe("with more text than fits into a message", () => {
    const tooMuch = "x".repeat(MAX_FRAME_BYTES);

    it("does not send a prompt", async () => {
      const lab = await openLab();
      const agent = new DrivenAgent();
      const laptop = await lab.connectMachine("Laptop", [agent]);
      const recorder = new RunRecorder();
      laptop
        .agent("scripted")
        .startRun(runRequest({ prompt: tooMuch }), recorder.listener);
      expect(await recorder.result()).toMatchObject({
        status: "failed",
        error: {
          message: expect.stringContaining("too large to send to Laptop"),
        },
      });
      expect(laptop.connected).toBe(true);
      expect(agent.started).toEqual([]);
    });

    it("ends the run whose answer does not fit", async () => {
      const lab = await openLab();
      const agent = new DrivenAgent();
      const laptop = await lab.connectMachine("Laptop", [agent]);
      const recorder = new RunRecorder();
      laptop.agent("scripted").startRun(runRequest(), recorder.listener);
      (await agent.turn()).finish(tooMuch);
      expect(await recorder.result()).toMatchObject({
        status: "failed",
        error: { message: expect.stringContaining("too large") },
      });
      expect(laptop.connected).toBe(true);
    });
  });
});
