import { request as send, type OutgoingHttpHeaders } from "node:http";
import { networkInterfaces } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolServer, withoutProxy } from "../mcp.js";
import type { RunTools } from "../types.js";

const inputSchema = { type: "object", properties: { note: {} } };
const DEFINITIONS: RunTools["definitions"] = [
  { name: "look", description: "Looks.", inputSchema, readOnly: true },
  { name: "change", description: "Changes.", inputSchema },
];

const servers: ToolServer[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

async function lend(
  call: RunTools["call"] = async () => "Done.",
  isOwnCall: (meta: unknown) => boolean | Promise<boolean> = () => true,
) {
  const tools = { definitions: DEFINITIONS, call: vi.fn(call) };
  const server = await ToolServer.start(tools, isOwnCall);
  servers.push(server);
  return { server, call: tools.call };
}

interface Sending {
  method?: string;
  headers?: OutgoingHttpHeaders;
  url?: string;
  /** Leaves out how long the body is. */
  chunked?: boolean;
}

/** Unlike `fetch`, this can say anything about where a request comes from. */
function post(server: ToolServer, body: string, sending: Sending = {}) {
  const { method = "POST", headers, url = server.url, chunked } = sending;
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const outgoing = send(url, {
      method,
      headers: {
        ...server.headers,
        ...(chunked ? {} : { "Content-Length": Buffer.byteLength(body) }),
        ...headers,
      },
    });
    outgoing.on("error", reject);
    outgoing.on("response", (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (part) => (text += part));
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode!, text }));
    });
    outgoing.end(body);
  });
}

const messageOf = (method: string, params?: object) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });

async function ask(server: ToolServer, method: string, params?: object) {
  const { status, text } = await post(server, messageOf(method, params));
  expect(status).toBe(200);
  return JSON.parse(text);
}

const use = async (server: ToolServer, name: string, more: object = {}) =>
  (await ask(server, "tools/call", { name, arguments: {}, ...more })).result;

describe("the tools of a run", () => {
  it("are listed as they are, and say which ones only read", async () => {
    const { server } = await lend();
    expect(await ask(server, "tools/list")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        tools: [
          {
            name: "look",
            description: "Looks.",
            inputSchema,
            annotations: { readOnlyHint: true },
          },
          {
            name: "change",
            description: "Changes.",
            inputSchema,
            annotations: {},
          },
        ],
      },
    });
  });

  it("get the input as it is, and give back their text", async () => {
    const { server, call } = await lend(async (name) => `${name}: 日本 🚀`);
    const input = { note: "Line one\n<b>$HOME</b> 日本" };
    expect(await use(server, "change", { arguments: input })).toEqual({
      content: [{ type: "text", text: "change: 日本 🚀" }],
    });
    await use(server, "look", { arguments: undefined });
    expect(call.mock.calls).toEqual([
      ["change", input],
      ["look", {}],
    ]);
  });

  it.each([
    ["2025-11-25", "2025-11-25"],
    ["2025-03-26", "2025-03-26"],
    ["2031-01-01", "2025-11-25"],
  ])("are for a client that speaks %s, in %s", async (wanted, spoken) => {
    const { server } = await lend();
    const { result } = await ask(server, "initialize", {
      protocolVersion: wanted,
      capabilities: { roots: { listChanged: true } },
      clientInfo: { name: "agent", version: "1" },
    });
    expect(result).toEqual({
      protocolVersion: spoken,
      capabilities: { tools: {} },
      serverInfo: { name: "porta_board", version: "1" },
    });
    const ready = { jsonrpc: "2.0", method: "notifications/initialized" };
    expect(await post(server, JSON.stringify(ready))).toEqual({
      status: 202,
      text: "",
    });
    expect((await ask(server, "ping")).result).toEqual({});
  });

  it("lets a newer client go on with a method that Porta knows", async () => {
    const { server } = await lend();
    expect(await ask(server, "server/discover")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32601, message: "Method not found" },
    });
  });

  it("say why they failed, but not at any length", async () => {
    const { server } = await lend(async (name) => {
      if (name === "look") throw new Error("The task has\nchanged.");
      throw "x".repeat(100_000);
    });
    expect(await use(server, "look")).toEqual({
      content: [{ type: "text", text: "The task has changed." }],
      isError: true,
    });
    const { content, isError } = await use(server, "change");
    expect(isError).toBe(true);
    expect(content[0].text).toHaveLength(2_000);
  });

  it("are the only ones, and only for the agent itself", async () => {
    const { server, call } = await lend(
      undefined,
      (meta) => (meta as { by?: string } | undefined)?.by === "agent",
    );
    expect(await use(server, "remove", { _meta: { by: "agent" } })).toEqual({
      content: [{ type: "text", text: "There is no such tool." }],
      isError: true,
    });
    for (const _meta of [undefined, null, "agent", { by: "subagent" }]) {
      expect((await use(server, "look", { _meta })).isError).toBe(true);
    }
    expect(call).not.toHaveBeenCalled();
    await use(server, "look", { _meta: { by: "agent" } });
    expect(call).toHaveBeenCalledTimes(1);
  });
});

describe("who can use them", () => {
  const useTool = messageOf("tools/call", { name: "change" });
  const portOf = (server: ToolServer) => new URL(server.url).port;

  it.each<[number, string, (server: ToolServer) => Sending]>([
    [401, "without a token", () => ({ headers: { Authorization: "" } })],
    [401, "a wrong token", () => ({ headers: { Authorization: "Bearer x" } })],
    [
      401,
      "the token in a place where it is written down",
      ({ url, headers }) => ({
        url: `${url}?access_token=${headers.Authorization.slice(7)}`,
        headers: { Authorization: "" },
      }),
    ],
    [
      403,
      "a website under a name of its own",
      (server) => ({ headers: { Host: `evil.test:${portOf(server)}` } }),
    ],
    [
      403,
      "another name of this machine",
      (server) => ({ headers: { Host: `localhost:${portOf(server)}` } }),
    ],
    [403, "a website", () => ({ headers: { Origin: "https://evil.test" } })],
    [403, "a page without origin", () => ({ headers: { Origin: "null" } })],
    [
      403,
      "another server on this machine",
      () => ({ headers: { Origin: "http://127.0.0.1:1" } }),
    ],
    [405, "who only listens", () => ({ method: "GET" })],
    [405, "who ends a session", () => ({ method: "DELETE" })],
  ])("answers %i to %s", async (status, _, sendingFor) => {
    const { server, call } = await lend();
    const body = sendingFor(server).method === "GET" ? "" : useTool;
    expect(await post(server, body, sendingFor(server))).toEqual({
      status,
      text: "",
    });
    expect(call).not.toHaveBeenCalled();
  });

  it("does not take the token of another run", async () => {
    const [first, second] = [await lend(), await lend()];
    const { headers } = first.server;
    expect(headers.Authorization).toMatch(/^Bearer [\w-]{43}$/);
    expect(await post(second.server, useTool, { headers })).toMatchObject({
      status: 401,
    });
    expect((await post(first.server, useTool)).status).toBe(200);
    expect(second.call).not.toHaveBeenCalled();
  });

  it("is only on this machine", async () => {
    const { server } = await lend();
    const { hostname } = new URL(server.url);
    expect(hostname).toBe("127.0.0.1");
    const others = Object.values(networkInterfaces())
      .flatMap((addresses) => addresses ?? [])
      .filter(({ family, internal }) => family === "IPv4" && !internal);
    for (const { address } of others) {
      const url = server.url.replace(hostname, address);
      await expect(post(server, useTool, { url })).rejects.toThrow(/ECONN/);
    }
  });

  it("does not read what is too long or no message, and goes on", async () => {
    const { server, call } = await lend();
    const tooLong = messageOf("tools/call", {
      name: "change",
      arguments: { note: "x".repeat(1_000_000) },
    });
    for (const chunked of [false, true]) {
      // It can also find the connection closed while it still sends.
      const status = await post(server, tooLong, { chunked }).then(
        (answer) => answer.status,
        () => 413,
      );
      expect(status).toBe(413);
    }
    for (const body of ["", "{", "null", "5", `[${useTool}]`, '{"id":1}'])
      expect(await post(server, body)).toEqual({ status: 400, text: "" });
    expect(call).not.toHaveBeenCalled();
    expect(await use(server, "change")).toMatchObject({
      content: [{ text: "Done." }],
    });
  });
});

describe("the end of a run", () => {
  it("cuts off a call that is at work, and takes no more", async () => {
    let finish = (_: string) => {};
    const { server, call } = await lend(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const answer = expect(use(server, "change")).rejects.toThrow(/hang up/);
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    server.close();
    await answer;
    await expect(use(server, "change")).rejects.toThrow(/ECONNREFUSED/);

    // Nobody waits for this any more. It must not stop Porta.
    finish("Too late.");
    await new Promise((resolve) => setTimeout(resolve, 20));
    server.close();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("drops a call that is still being checked", async () => {
    let allow = (_: boolean) => {};
    const isOwnCall = vi.fn(
      () => new Promise<boolean>((resolve) => (allow = resolve)),
    );
    const { server, call } = await lend(undefined, isOwnCall);
    const answer = expect(use(server, "change")).rejects.toThrow(/hang up/);
    await vi.waitFor(() => expect(isOwnCall).toHaveBeenCalled());
    server.close();
    allow(true);
    await answer;
    expect(call).not.toHaveBeenCalled();
  });

  it("drops a call that has only arrived in part", async () => {
    const { server, call } = await lend();
    const body = messageOf("tools/call", { name: "change" });
    const outgoing = send(server.url, {
      method: "POST",
      headers: { ...server.headers, "Content-Length": body.length },
    });
    const failure = new Promise<Error>((resolve) =>
      outgoing.on("error", resolve),
    );
    outgoing.write(body.slice(0, 20));
    await new Promise((resolve) => setTimeout(resolve, 50));
    server.close();
    outgoing.end(body.slice(20));
    expect(await failure).toBeInstanceOf(Error);
    expect(call).not.toHaveBeenCalled();
  });
});

describe("a proxy", () => {
  it.each([
    [{}, "127.0.0.1"],
    [{ NO_PROXY: "a.test" }, "a.test,127.0.0.1"],
    [{ no_proxy: "a.test", NO_PROXY: "a.test" }, "a.test,127.0.0.1"],
    [{ no_proxy: "b.test", NO_PROXY: "a.test" }, "a.test,b.test,127.0.0.1"],
    // Next to others, programs take this for a name.
    [{ no_proxy: "*" }, "*"],
  ])("does not see the token, with %j", (env, hosts) => {
    const own = { HTTP_PROXY: "http://proxy.test", ...env };
    expect(withoutProxy(own)).toEqual({
      HTTP_PROXY: "http://proxy.test",
      NO_PROXY: hosts,
      no_proxy: hosts,
    });
  });
});
