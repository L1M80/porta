import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const state = vi.hoisted(() => ({ tempHome: "" }));
const platformMocks = vi.hoisted(() => ({
  isPidAlive: vi.fn(),
  discoverFromProcess: vi.fn(),
  discoverPortsForPid: vi.fn(),
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => state.tempHome,
  };
});

vi.mock("../platform/index.js", () => ({
  platformAdapter: {
    isPidAlive: platformMocks.isPidAlive,
    discoverFromProcess: platformMocks.discoverFromProcess,
    discoverPortsForPid: platformMocks.discoverPortsForPid,
  },
}));

async function listen(
  statusCode: number,
  body: string,
  contentType = "text/plain",
): Promise<{ server: Server; port: number }> {
  const server = createServer((_req, res) => {
    res.statusCode = statusCode;
    res.setHeader("content-type", contentType);
    res.end(body);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected TCP server address");
  }
  return { server, port: address.port };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

async function writeDaemonFile(
  port: number,
  fileName = "ls_fake.json",
  ports = { httpsPort: port, httpPort: 0 },
): Promise<void> {
  const daemonDir = join(state.tempHome, ".gemini", "antigravity", "daemon");
  await mkdir(daemonDir, { recursive: true });
  await writeFile(
    join(daemonDir, fileName),
    JSON.stringify({
      pid: 999999,
      ...ports,
      lspPort: 0,
      csrfToken: "fake-token",
    }),
  );
}

describe("daemon discovery validation", () => {
  beforeEach(async () => {
    vi.resetModules();
    state.tempHome = await mkdtemp(join(tmpdir(), "porta-discovery-"));
    platformMocks.isPidAlive.mockResolvedValue(true);
    platformMocks.discoverFromProcess.mockResolvedValue([]);
    platformMocks.discoverPortsForPid.mockResolvedValue([]);
  });

  afterEach(async () => {
    vi.clearAllMocks();
    await rm(state.tempHome, { recursive: true, force: true });
    state.tempHome = "";
  });

  it("drops daemon entries whose port is not serving GetWorkspaceInfos", async () => {
    const { server, port } = await listen(404, "not an LS");
    try {
      await writeDaemonFile(port);
      const { discoverInstances } = await import("../discovery.js");

      await expect(discoverInstances()).resolves.toEqual([]);
    } finally {
      await closeServer(server);
    }
  });

  it("keeps reachable hub daemon entries without workspace folders", async () => {
    const { server, port } = await listen(
      200,
      JSON.stringify({ homeDirUri: "file:///home/user" }),
      "application/json",
    );
    try {
      await writeDaemonFile(port);
      const { discoverInstances } = await import("../discovery.js");

      await expect(discoverInstances()).resolves.toMatchObject([
        {
          pid: 999999,
          httpsPort: port,
          source: "daemon",
        },
      ]);
    } finally {
      await closeServer(server);
    }
  });

  it("discovers agy hub daemon files and keeps their csrf token", async () => {
    const { server, port } = await listen(
      200,
      JSON.stringify({ homeDirUri: "file:///home/user" }),
      "application/json",
    );
    try {
      let receivedCsrfToken: string | string[] | undefined;
      server.on("request", ({ headers }) => {
        receivedCsrfToken = headers["x-codeium-csrf-token"];
      });
      await writeDaemonFile(port, `hub_${port}.json`);
      platformMocks.discoverFromProcess.mockResolvedValue([
        {
          pid: 999999,
          csrfToken: "agy_no_csrf",
          appDataDir: "antigravity",
          httpsPort: 0,
          httpPort: 0,
          lspPort: 0,
        },
      ]);
      const { discoverInstances } = await import("../discovery.js");

      await expect(discoverInstances()).resolves.toMatchObject([
        {
          pid: 999999,
          httpsPort: port,
          csrfToken: "fake-token",
          appDataDir: "antigravity",
          source: "daemon",
        },
      ]);
      expect(receivedCsrfToken).toBe("fake-token");
    } finally {
      await closeServer(server);
    }
  });

  it("discovers hubs that have only an HTTP port, as since Antigravity 2.43", async () => {
    const { server, port } = await listen(
      200,
      JSON.stringify({
        homeDirUri: "file:///home/user",
        workspaceInfos: [{ workspaceUri: "file:///work/app" }],
      }),
      "application/json",
    );
    try {
      const ports = { httpsPort: 0, httpPort: port };
      await writeDaemonFile(port, `hub_${port}.json`, ports);
      const { discoverInstances } = await import("../discovery.js");

      await expect(discoverInstances()).resolves.toMatchObject([
        { httpsPort: port, workspaceId: "file_work_app", isHub: true },
      ]);
    } finally {
      await closeServer(server);
    }
  });

  it("lists the processes in the same order, whichever answers first", async () => {
    const info = JSON.stringify({ homeDirUri: "file:///home/user" });
    const servers = [
      await listen(200, info, "application/json"),
      await listen(200, info, "application/json"),
    ];
    try {
      const ports = { httpsPort: 0, httpPort: 0, lspPort: 0 };
      platformMocks.discoverFromProcess.mockResolvedValue([
        { pid: 1, csrfToken: "one", ...ports },
        { pid: 2, csrfToken: "two", ...ports },
      ]);
      const { discoverInstances } = await import("../discovery.js");

      for (const slow of [1, 2]) {
        platformMocks.discoverPortsForPid.mockImplementation(async (pid) => {
          if (pid === slow) await new Promise((done) => setTimeout(done, 20));
          return [servers[pid - 1]!.port];
        });
        await expect(discoverInstances()).resolves.toMatchObject([
          { pid: 1, httpsPort: servers[0]!.port },
          { pid: 2, httpsPort: servers[1]!.port },
        ]);
      }
    } finally {
      for (const { server } of servers) await closeServer(server);
    }
  });
});
