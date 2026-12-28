/** A whole Porta server, as other programs and websites meet it. */

import { request } from "node:http";
import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LSInstance } from "../discovery.js";
import { discovery } from "../routing.js";
import {
  createPortaServer,
  type PortaServer,
  type PortaServerOptions,
} from "../server.js";

let server: PortaServer;
let base: string;

async function startServer(more: Partial<PortaServerOptions> = {}) {
  server = createPortaServer({
    host: "127.0.0.1",
    port: 0,
    allowedOrigins: ["https://porta.example.com"],
    allowedHosts: [],
    accessToken: undefined,
    ...more,
  });
  base = `127.0.0.1:${await server.listen()}`;
}

const JSON_TYPE = { "content-type": "application/json" };

async function statusOf(
  target: string,
  headers: Record<string, string> = {},
): Promise<number> {
  const [method, path] = target.split(" ");
  const { status } = await fetch(`http://${base}${path}`, {
    method,
    headers,
    ...(method === "POST" ? { body: "{}" } : {}),
  });
  return status;
}

/** What the server answers to a request that no proper client would send. */
const upgrade = (target: string, headers: string[] = []) =>
  new Promise<string>((resolve, reject) => {
    const [host, port] = base.split(":");
    const socket = connect(Number(port), host);
    let answer = "";
    socket.on("data", (chunk) => {
      answer += String(chunk);
      // It worked. Nobody is going to talk about anything else.
      if (answer.startsWith("HTTP/1.1 101")) socket.destroy();
    });
    socket.on("close", () => resolve(answer.split("\r\n")[0]));
    socket.on("error", reject);
    socket.write(
      [
        `GET ${target} HTTP/1.1`,
        `Host: ${base}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        ...headers,
        "\r\n",
      ].join("\r\n"),
    );
  });

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  // It may be running on the computer that runs this test.
  vi.spyOn(discovery, "getInstances").mockResolvedValue([]);
});

afterEach(() => {
  server.close();
  vi.restoreAllMocks();
});

/** `fetch` does not let anybody choose the host. */
const get = (path: string, host: string) =>
  new Promise<number>((resolve, reject) => {
    request(`http://${base}${path}`, { headers: { host } }, (response) => {
      response.resume();
      resolve(response.statusCode!);
    })
      .on("error", reject)
      .end();
  });

describe("another website", () => {
  it("cannot read anything by pointing its name at Porta", async () => {
    await startServer();
    const [, port] = base.split(":");
    for (const path of ["/api/conversations", "/api/models", "/api/health"])
      expect(await get(path, `evil.example:${port}`)).toBe(403);
    expect(await get("/api/health", `localhost:${port}`)).toBe(200);
    expect(await get("/api/health", "porta.example.com")).toBe(200);
  });

  it("cannot take a private name either, unless Porta is there for the network", async () => {
    await startServer();
    const [, port] = base.split(":");
    expect(await get("/api/health", `evil.lan:${port}`)).toBe(403);
    server.close();
    await startServer({ host: "0.0.0.0" });
    const [, open] = base.split(":");
    expect(await get("/api/health", `desktop.lan:${open}`)).toBe(200);
  });

  it("cannot make Antigravity act", async () => {
    await startServer();
    const post = (headers: Record<string, string>) =>
      statusOf("POST /api/conversations", headers);
    // Browsers send both without asking Porta first.
    for (const type of ["text/plain", "text/plain; application/json"])
      expect(await post({ "content-type": type })).toBe(415);
    const foreign = { ...JSON_TYPE, origin: "https://evil.example" };
    expect(await post(foreign)).toBe(403);
    expect(await statusOf("DELETE /api/conversations/c-1", foreign)).toBe(403);
    // Porta takes these. There is only no Antigravity.
    const own = { ...JSON_TYPE, origin: "https://porta.example.com" };
    expect(await post(own)).toBe(503);
    expect(await post(JSON_TYPE)).toBe(503);
  });

  it("is told apart from the web app by its address", async () => {
    await startServer();
    const post = (origin: string) =>
      statusOf("POST /api/conversations", {
        ...JSON_TYPE,
        "x-forwarded-host": "192.168.1.23:3070",
        origin,
      });
    expect(await post("http://192.168.1.23:3070")).toBe(503);
    expect(await post("http://192.168.1.23:8000")).toBe(403);
    // It may not read the answer either.
    const { headers } = await fetch(`http://${base}/api/health`, {
      headers: { origin: "http://192.168.1.23:8000" },
    });
    expect(headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("a Porta that asks for its access token", () => {
  const instance = { pid: 1, httpsPort: 2, source: "process" } as LSInstance;
  const COOKIE = "porta_access=a%20token%2F1";

  it("tells others only that it is there", async () => {
    vi.mocked(discovery.getInstances).mockResolvedValue([instance]);
    await startServer({ accessToken: "a token/1" });
    for (const wrong of [
      {},
      { cookie: "porta_access=another" },
      { cookie: "porta_access=%E0%A4%A" },
      { authorization: "Bearer a" },
      { authorization: "Basic a token/1" },
    ] as Record<string, string>[]) {
      const headers = { ...JSON_TYPE, ...wrong };
      for (const target of [
        "GET /api/conversations",
        "GET /api/models",
        "GET /api/files?uri=x.png",
        "POST /api/conversations",
        "POST /api/rpc/GetAllCascadeTrajectories",
      ])
        expect(await statusOf(target, headers)).toBe(401);
      // A program that watches Porta needs no more than that.
      const health = await fetch(`http://${base}/api/health`, { headers });
      expect(await health.json()).toEqual({
        status: "ok",
        languageServers: [],
      });
    }
  });

  it.each([
    ["the cookie of the web app", { cookie: `theme=dark; ${COOKIE}` }, ""],
    ["a header", { authorization: "Bearer a token/1" }, ""],
    ["the address", {}, "access_token=a%20token%2F1"],
  ])("answers when it comes in %s", async (_name, known, query) => {
    await startServer({ accessToken: "a token/1" });
    const headers = known as Record<string, string>;
    const health = await fetch(`http://${base}/api/health?${query}`, {
      headers,
    });
    expect(await health.json()).toHaveProperty("proxy");
    // There is only no Antigravity.
    expect(await statusOf(`GET /api/models?${query}`, headers)).toBe(503);
    const lines = Object.entries(headers).map(
      ([key, value]) => `${key}: ${value}`,
    );
    const target = `/api/conversations/c-1/ws?${query}`;
    expect(await upgrade(target, lines)).toMatch(/ 101 /);
  });

  it("opens no WebSocket without it", async () => {
    await startServer({ accessToken: "a token/1" });
    expect(await upgrade("/api/conversations/c-1/ws")).toBe(
      "HTTP/1.1 401 Unauthorized",
    );
  });

  it("answers nobody when it was not told which one", async () => {
    await startServer({ accessToken: "" });
    const headers = { cookie: "porta_access=" };
    expect(await statusOf("GET /api/models", headers)).toBe(401);
  });
});

describe("a WebSocket request", () => {
  it.each([
    ["a path that nobody handles", "/api/nothing/ws"],
    ["a URL that cannot be parsed", "http://["],
  ])("is refused for %s, and Porta goes on", async (_name, target) => {
    await startServer();
    expect(await upgrade(target)).toBe("");
    expect(await statusOf("GET /api/health")).toBe(200);
  });

  it("is refused from a website that Porta does not know", async () => {
    await startServer();
    const from = (origin: string, ...more: string[]) =>
      upgrade("/api/conversations/c-1/ws", [`Origin: ${origin}`, ...more]);
    expect(await from("https://evil.example")).toBe("HTTP/1.1 403 Forbidden");
    expect(await from("https://porta.example.com")).toMatch(/ 101 /);

    const asked = "X-Forwarded-Host: localhost:4000";
    expect(await from("http://localhost:4000", asked)).toMatch(/ 101 /);
    expect(await from("http://localhost:8000", asked)).toMatch(/ 403 /);
  });
});
