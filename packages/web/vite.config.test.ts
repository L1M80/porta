// @vitest-environment node

/** The servers of the web app, with Porta behind them. */

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import {
  createServer as createHttpServer,
  request,
  type IncomingHttpHeaders,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer, preview, type InlineConfig } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listen = (server: Server) =>
  new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve((server.address() as AddressInfo).port),
    );
  });

const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

const COMMON: InlineConfig = {
  configFile: fileURLToPath(new URL("vite.config.ts", import.meta.url)),
  logLevel: "silent",
};

/** Both return the port and how to stop. */
const start = {
  async vite() {
    const server = await createServer({
      ...COMMON,
      server: { port: 0, strictPort: false, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    await server.listen();
    const { port } = server.httpServer!.address() as AddressInfo;
    return { port, stop: () => server.close() };
  },
  async "vite preview"() {
    const server = await preview({
      ...COMMON,
      // The app may not be built yet. Any folder with a page will do.
      build: { outDir: "." },
      preview: { port: 0, strictPort: false },
    });
    const { port } = server.httpServer.address() as AddressInfo;
    return { port, stop: () => server.close() };
  },
};

describe.each(["vite", "vite preview"] as const)("%s", (command) => {
  let porta: Server;
  /** What Porta got to see. */
  let seen: IncomingHttpHeaders[];
  let port: number;
  let stop: (() => Promise<void>) | undefined;

  async function startWeb(env: Record<string, string> = {}) {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    ({ port, stop } = await start[command]());
  }

  const ask = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ status?: number; headers: IncomingHttpHeaders }>(
      (resolve, reject) => {
        const asked = request({ host: "127.0.0.1", port, path, headers });
        asked.on("error", reject);
        asked.on("response", (response) => {
          response.resume();
          resolve({ status: response.statusCode, headers: response.headers });
        });
        asked.on("upgrade", (response, socket) => {
          socket.destroy();
          resolve({ status: response.statusCode, headers: response.headers });
        });
        asked.end();
      },
    );
  const openSocket = (headers: Record<string, string> = {}) =>
    ask("/api/conversations/c-1/ws", {
      connection: "Upgrade",
      upgrade: "websocket",
      ...headers,
    });

  beforeEach(async () => {
    seen = [];
    porta = createHttpServer((req, res) => {
      seen.push(req.headers);
      res.setHeader("content-type", "application/json").end("{}");
    });
    porta.on("upgrade", (req, socket) => {
      seen.push(req.headers);
      socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
    });
    // Whatever the .env file of this computer says.
    vi.stubEnv("PORTA_HOST", "127.0.0.1");
    vi.stubEnv("PORTA_PORT", String(await listen(porta)));
    for (const name of [
      "PORTA_BASE_PATH",
      "PORTA_CORS_ORIGINS",
      "PORTA_ALLOWED_HOSTS",
      "PORTA_REQUIRE_AUTH",
      "PORTA_ACCESS_TOKEN",
    ])
      vi.stubEnv(name, "");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await stop?.();
    stop = undefined;
    await close(porta);
  });

  it("tells Porta under which address somebody has opened it", async () => {
    await startWeb();
    const host = "192.168.1.23:3070";
    expect((await ask("/api/health", { host })).status).toBe(200);
    expect((await openSocket({ host })).status).toBe(101);
    expect(seen.map((headers) => headers["x-forwarded-host"])).toEqual([
      host,
      host,
    ]);

    // The server in front of it knows better.
    const forwarded = { host, "x-forwarded-host": "porta.example.com" };
    await ask("/api/health", forwarded);
    expect(seen.at(-1)?.["x-forwarded-host"]).toBe("porta.example.com");
  });

  it("lets the page of another program read nothing", async () => {
    await startWeb();
    const origin = "http://localhost:8000";
    const { headers } = await ask("/api/conversations", { origin });
    expect(headers).not.toHaveProperty("access-control-allow-origin");
  });

  it("can be shown in a frame only by pages that may use Porta", async () => {
    await startWeb({ PORTA_CORS_ORIGINS: "https://home.example.com/" });
    const { status, headers } = await ask("/");
    expect(status).toBe(200);
    const policy = headers["content-security-policy"];
    expect(policy).toMatch(
      /^frame-ancestors 'self' .* https:\/\/home\.example\.com$/,
    );

    // A browser can still have the page from before the setting was changed.
    const again = await ask("/", {
      accept: "text/html,*/*;q=0.8",
      "if-none-match": headers.etag!,
    });
    expect(again.headers["content-security-policy"]).toBe(policy);
  });

  it("can be shown in a frame by a page from the disk that is allowed", async () => {
    await startWeb({ PORTA_CORS_ORIGINS: "file:///home/me/start.html" });
    const { headers } = await ask("/");
    expect(headers["content-security-policy"]).toMatch(
      /^frame-ancestors 'self' .* file:$/,
    );
  });

  it("asks for the access token, and signs in who has it", async () => {
    await startWeb({
      PORTA_REQUIRE_AUTH: "1",
      PORTA_ACCESS_TOKEN: "secret",
    });
    for (const path of ["/", "/api/health"])
      expect((await ask(path)).status).toBe(401);
    expect((await openSocket()).status).toBe(401);
    expect(seen).toEqual([]);

    const signIn = await ask("/?access_token=secret");
    expect(signIn.status).toBe(302);
    const [cookie] = signIn.headers["set-cookie"]![0].split(";");
    expect((await ask("/api/health", { cookie })).status).toBe(200);
    expect((await openSocket({ cookie })).status).toBe(101);
  });
});

describe("vite build", () => {
  let outDir: string;

  beforeEach(() => {
    outDir = mkdtempSync(join(tmpdir(), "porta-build-"));
  });

  afterEach(() => rmSync(outDir, { recursive: true }));

  it("ships the layout with the app, without a second request for its CSS", async () => {
    await build({ ...COMMON, base: "/porta/", build: { outDir } });
    const page = readFileSync(join(outDir, "index.html"), "utf8");
    expect(page).not.toMatch(/href="[^"]+\.css"/);
    const entry = page.match(/src="\/porta\/(assets\/[^"]+\.js)"/)?.[1];
    expect(entry).toBeDefined();
    const app = readFileSync(join(outDir, entry!), "utf8");
    expect(app).toMatch(/\.app-layout\s*\{/);
    expect(app).toMatch(/\.sidebar\s*\{/);
  });

  it("makes a service worker that shows notifications, always in their newest version", async () => {
    await build({ ...COMMON, build: { outDir } });
    const file = readFileSync(join(outDir, "push-worker.js"));
    const version = createHash("sha256").update(file).digest("hex").slice(0, 8);
    expect(readFileSync(join(outDir, "sw.js"), "utf8")).toContain(
      `importScripts("push-worker.js?v=${version}")`,
    );
  });
});
