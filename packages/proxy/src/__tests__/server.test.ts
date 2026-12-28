/** A whole Porta server, with another machine connected to it. */

import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { AdapterError } from "../adapters/types.js";
import type {
  AddEnvironmentResponse,
  CreateThreadResponse,
  EnvironmentsResponse,
  FolderProject,
  SessionsResponse,
  ThreadFrame,
  ThreadResponse,
} from "../contract/index.js";
import { EnvironmentHost } from "../environments/index.js";
import type { LSInstance } from "../discovery.js";
import { discovery } from "../routing.js";
import {
  createPortaServer,
  type PortaServer,
  type PortaServerOptions,
} from "../server.js";
import { ChatFollower } from "../push/chat-follower.js";
import { Notifier } from "../push/notifier.js";
import { FakeBrowser } from "../testing/fake-browser.js";
import { FakeLanguageServer } from "../testing/fake-language-server.js";
import { FakePushService } from "../testing/fake-push-service.js";
import { gate } from "../testing/hub-harness.js";
import { ScriptedAdapter } from "../testing/scripted-adapter.js";

const PROJECT = { name: "porta", path: "/work/porta" };

let dataFolder: string;
let server: PortaServer;
let base: string;
const closing: (() => unknown)[] = [];

async function startServer(
  adapters: ScriptedAdapter[] = [],
  more: Partial<PortaServerOptions> = {},
): Promise<PortaServer> {
  const started = createPortaServer({
    host: "127.0.0.1",
    port: 0,
    dataFolder,
    name: "desktop",
    adapters,
    allowedOrigins: ["https://porta.example.com"],
    allowedHosts: [],
    accessToken: undefined,
    ...more,
  });
  base = `127.0.0.1:${await started.listen()}`;
  return started;
}

/** Only its ID matters here: the server has routes that belong to it. */
const antigravity = () =>
  new ScriptedAdapter({ id: "antigravity", name: "Antigravity" });

/** What the tests know when Porta asks for a token. */
let headers: Record<string, string> = {};

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`http://${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(answer.error), { status: response.status });
  return answer as T;
}

/** Starts Porta on another machine and waits until its agents are there. */
async function connectMachine(
  name: string,
  adapter: ScriptedAdapter,
): Promise<string> {
  const { environment, token } = await call<AddEnvironmentResponse>(
    "POST",
    "/api/environments",
    { name },
  );
  const machine = new EnvironmentHost({
    url: `http://${base}`,
    token,
    adapters: [adapter],
    onGiveUp: () => {},
  });
  closing.push(() => machine.close());
  machine.start();
  await vi.waitFor(async () => {
    const { environments } = await call<EnvironmentsResponse>(
      "GET",
      "/api/environments",
    );
    expect(environments.find(({ id }) => id === environment.id)).toMatchObject({
      name,
      connected: true,
      agents: [{ adapterId: adapter.id, state: "ready" }],
    });
  });
  return environment.id;
}

const transcriptOf = ({ thread, messages }: ThreadResponse) =>
  messages.map(({ authorId, text }) => {
    const author = thread.participants.find(({ id }) => id === authorId);
    return `${author?.name}: ${text}`;
  });

beforeEach(() => {
  headers = {};
  vi.spyOn(console, "log").mockImplementation(() => {});
  // It may be running on the computer that runs this test.
  vi.spyOn(discovery, "getInstances").mockResolvedValue([]);
  dataFolder = mkdtempSync(join(tmpdir(), "porta-server-"));
});

afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  await server.close();
  rmSync(dataFolder, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("folder projects", () => {
  const add = (path: string) =>
    call<FolderProject>("POST", "/api/projects", { path });
  const browse = (path: string) =>
    call("POST", "/api/projects/browse", { path });

  it("keeps empty projects by path, without Antigravity, across restarts", async () => {
    const a = mkdtempSync(join(dataFolder, "first-"));
    const b = mkdtempSync(join(dataFolder, "second-"));
    const file = join(a, "notes");
    writeFileSync(file, "keep me");
    server = await startServer();
    await expect(browse(dataFolder)).resolves.toMatchObject({
      path: dataFolder,
      folders: [
        { name: expect.stringMatching(/^first-/), path: a },
        { name: expect.stringMatching(/^second-/), path: b },
      ],
      truncated: false,
    });
    await expect(browse(a)).resolves.toMatchObject({
      folders: [],
      parent: dataFolder,
    });
    expect(existsSync(join(dataFolder, "projects.json"))).toBe(false);
    const first = await add(a);
    const second = await add(b);
    expect(await add(a + "/.")).toEqual(first);
    await server.close();
    server = await startServer();
    await expect(call("GET", "/api/threads")).resolves.toEqual({
      projects: [second, first],
      threads: [],
    });
    await call("DELETE", "/api/projects/" + first.id);
    expect(readFileSync(file, "utf8")).toBe("keep me");
    await expect(call("GET", "/api/threads")).resolves.toEqual({
      projects: [second],
      threads: [],
    });
  });

  it("accepts only existing folders and never creates them", async () => {
    server = await startServer();
    const file = join(dataFolder, "file");
    writeFileSync(file, "");
    for (const path of ["", ".", file, join(dataFolder, "missing")]) {
      await expect(add(path)).rejects.toMatchObject({ status: 400 });
      await expect(browse(path)).rejects.toMatchObject({ status: 400 });
    }
    expect(existsSync(join(dataFolder, "missing"))).toBe(false);
    expect(existsSync(join(dataFolder, "projects.json"))).toBe(false);
  });

  it("leaves a damaged registry alone and still lists threads", async () => {
    const file = join(dataFolder, "projects.json");
    writeFileSync(file, "{");
    server = await startServer();
    await expect(call("GET", "/api/threads")).resolves.toMatchObject({
      threads: [],
      projectProblem: expect.stringContaining("projects.json"),
    });
    await expect(add(dataFolder)).rejects.toMatchObject({ status: 503 });
    expect(readFileSync(file, "utf8")).toBe("{");
  });

  it("protects the folder picker like other changes", async () => {
    server = await startServer([], { accessToken: "only-here" });
    await expect(browse(dataFolder)).rejects.toMatchObject({ status: 401 });
    await expect(add(dataFolder)).rejects.toMatchObject({ status: 401 });
  });
});

describe("Porta server", () => {
  it("works without Antigravity and tells clients its contract version", async () => {
    server = await startServer();
    await expect(call("GET", "/api/health")).resolves.toMatchObject({
      status: "ok",
      contractVersion: 1,
      languageServers: [],
    });
    await expect(call("GET", "/api/threads")).resolves.toEqual({
      threads: [],
      projects: [],
    });
  });

  it("leaves nothing behind until there is something to save", async () => {
    const folder = join(dataFolder, "new");
    server = await startServer([], { dataFolder: folder });
    await call("GET", "/api/threads");
    await call("GET", "/api/sessions");
    await call("GET", "/api/environments");
    expect(existsSync(folder)).toBe(false);
    await call("POST", "/api/environments", { name: "laptop" });
    expect(readdirSync(folder).sort()).toEqual([
      "environments.json",
      "server.lock",
    ]);
  });

  it("brings agents on two machines into one thread", async () => {
    const codex = new ScriptedAdapter({
      id: "codex",
      name: "Codex",
      script: () => "Use a cache.",
    });
    const claude = new ScriptedAdapter({
      id: "claude-code",
      name: "Claude Code",
      script: () => "> Use a cache.\n\nWho invalidates it?",
    });
    server = await startServer([codex]);
    const laptop = await connectMachine("laptop", claude);

    const { thread } = await call<CreateThreadResponse>(
      "POST",
      "/api/threads",
      {
        project: PROJECT,
        agents: [
          { environmentId: "local", adapterId: "codex", cwd: PROJECT.path },
        ],
        message: { text: "Design it.", clientMessageId: "m-1" },
      },
    );

    const frames: ThreadFrame[] = [];
    const socket = new WebSocket(
      `ws://${base}/api/threads/${thread.id}/ws?after=0`,
    );
    closing.push(() => socket.terminate());
    socket.on("message", (data) => frames.push(JSON.parse(String(data))));

    const read = () => call<ThreadResponse>("GET", `/api/threads/${thread.id}`);
    await vi.waitFor(async () =>
      expect((await read()).messages).toHaveLength(2),
    );

    const { participant } = await call<{ participant: { id: string } }>(
      "POST",
      `/api/threads/${thread.id}/participants`,
      {
        environmentId: laptop,
        adapterId: "claude-code",
        cwd: "/home/me/porta",
        share: { mode: "all" },
      },
    );
    await call("POST", `/api/threads/${thread.id}/messages`, {
      text: "Challenge this.",
      clientMessageId: "m-2",
      to: [participant.id],
    });
    await vi.waitFor(async () =>
      expect(transcriptOf(await read())).toEqual([
        "You: Design it.",
        "Codex: Use a cache.",
        "You: Challenge this.",
        "Claude Code: > Use a cache.\n\nWho invalidates it?",
      ]),
    );
    expect(claude.started[0]).toMatchObject({ cwd: "/home/me/porta" });
    expect(claude.prompts[0]).toContain("Use a cache.");

    // The client that was connected all the time has seen the same.
    const { seq } = await read();
    await vi.waitFor(() => {
      const seen = frames.flatMap((frame) =>
        frame.type === "event" ? [frame.event.seq] : [],
      );
      expect(seen).toEqual(
        Array.from({ length: seq }, (_, index) => index + 1),
      );
    });
  });

  it("lists the models of an agent on any machine", async () => {
    const claude = new ScriptedAdapter({ id: "claude-code" });
    server = await startServer([new ScriptedAdapter({ id: "codex" })]);
    const laptop = await connectMachine("laptop", claude);
    claude.currentModels = {
      models: [{ id: "opus", name: "Opus", description: "Big" }],
      usual: "opus",
    };
    const models = (machine: string, agent: string) =>
      call("GET", `/api/environments/${machine}/agents/${agent}/models`);

    expect(await models("local", "codex")).toMatchObject({
      models: [{ id: "large", name: "Large" }, { id: "small" }],
    });
    expect(await models(laptop, "claude-code")).toEqual(claude.currentModels);
    await expect(models("local", "claude-code")).rejects.toMatchObject({
      status: 404,
    });

    claude.models = () =>
      Promise.reject(new AdapterError("agent_unavailable", "Not signed in."));
    await expect(models(laptop, "claude-code")).rejects.toMatchObject({
      status: 503,
      message: "Not signed in.",
    });
  });

  it("lists sessions of every machine and keeps equal IDs apart", async () => {
    const session = { id: "s-1", cwd: PROJECT.path, turns: [] };
    const local = new ScriptedAdapter({ id: "codex", name: "Codex" });
    local.addSession({ ...session, title: "On the desktop" });
    const remote = new ScriptedAdapter({ id: "codex", name: "Codex" });
    remote.addSession({ ...session, title: "On the laptop" });
    server = await startServer([local]);
    const laptop = await connectMachine("laptop", remote);

    const { sessions, problems } = await call<SessionsResponse>(
      "GET",
      "/api/sessions?project=porta",
    );
    expect(problems).toEqual([]);
    expect(
      sessions.map(({ environmentId, title }) => [environmentId, title]).sort(),
    ).toEqual(
      [
        ["local", "On the desktop"],
        [laptop, "On the laptop"],
      ].sort(),
    );
  });

  it("locks out a machine that was removed", async () => {
    server = await startServer();
    const laptop = await connectMachine(
      "laptop",
      new ScriptedAdapter({ id: "codex", name: "Codex" }),
    );
    await call("DELETE", `/api/environments/${laptop}`);
    const { environments } = await call<EnvironmentsResponse>(
      "GET",
      "/api/environments",
    );
    expect(environments.map(({ name }) => name)).toEqual(["desktop"]);
    await expect(
      call("DELETE", `/api/environments/${laptop}`),
    ).rejects.toMatchObject({
      status: 404,
    });
  });

  it("keeps threads and machines across a restart", async () => {
    const newCodex = () => new ScriptedAdapter({ id: "codex", name: "Codex" });
    server = await startServer([newCodex()]);
    await call("POST", "/api/environments", { name: "laptop" });
    const { thread } = await call<CreateThreadResponse>(
      "POST",
      "/api/threads",
      {
        agents: [
          { environmentId: "local", adapterId: "codex", cwd: PROJECT.path },
        ],
        message: { text: "Hello", clientMessageId: "m-1" },
      },
    );
    const read = () => call<ThreadResponse>("GET", `/api/threads/${thread.id}`);
    await vi.waitFor(async () =>
      expect(transcriptOf(await read())).toEqual([
        "You: Hello",
        "Codex: Echo: Hello",
      ]),
    );
    await server.close();

    server = await startServer([newCodex()]);
    expect(transcriptOf(await read())).toEqual([
      "You: Hello",
      "Codex: Echo: Hello",
    ]);
    const { environments } = await call<EnvironmentsResponse>(
      "GET",
      "/api/environments",
    );
    expect(
      environments.map(({ name, connected }) => [name, connected]),
    ).toEqual([
      ["desktop", true],
      ["laptop", false],
    ]);
  });

  it("lets only one server change the threads and machines of a folder", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server = await startServer();
    const second = await startServer();
    closing.push(() => second.close());
    for (const path of ["/api/threads", "/api/push"])
      await expect(call("GET", path)).rejects.toMatchObject({ status: 503 });
    await expect(
      call("POST", "/api/environments", { name: "laptop" }),
    ).rejects.toMatchObject({ status: 503 });
    // One-to-one conversations do not need the folder.
    await expect(call("GET", "/api/health")).resolves.toMatchObject({
      status: "ok",
    });
  });
});

describe("another website", () => {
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

  it("cannot read anything by pointing its name at Porta", async () => {
    server = await startServer();
    const [, port] = base.split(":");
    for (const path of ["/api/threads", "/api/conversations", "/api/health"])
      expect(await get(path, `evil.example:${port}`)).toBe(403);
    expect(await get("/api/threads", `localhost:${port}`)).toBe(200);
    expect(await get("/api/threads", "porta.example.com")).toBe(200);
  });

  it("cannot take a private name either, unless Porta is there for the network", async () => {
    server = await startServer();
    const [, port] = base.split(":");
    expect(await get("/api/health", `evil.lan:${port}`)).toBe(403);
    await server.close();
    server = await startServer([], { host: "0.0.0.0" });
    const [, open] = base.split(":");
    expect(await get("/api/health", `desktop.lan:${open}`)).toBe(200);
  });

  it("cannot make an agent act, not in a one-to-one conversation either", async () => {
    server = await startServer([antigravity()]);
    // Porta takes these. There is only no Antigravity, and no agent is named.
    const taken = { "/api/threads": 400, "/api/conversations": 503 };
    for (const [path, status] of Object.entries(taken)) {
      const post = (headers: Record<string, string>) =>
        fetch(`http://${base}${path}`, { method: "POST", headers, body: "{}" });
      const json = { "content-type": "application/json" };
      // Browsers send both without asking Porta first.
      for (const type of ["text/plain", "text/plain; application/json"])
        expect((await post({ "content-type": type })).status).toBe(415);
      const origin = "https://evil.example";
      expect((await post({ ...json, origin })).status).toBe(403);
      const remove = await fetch(`http://${base}${path}/x-1`, {
        method: "DELETE",
        headers: { ...json, origin },
      });
      expect(remove.status).toBe(403);
      const own = await post({ ...json, origin: "https://porta.example.com" });
      expect(own.status).toBe(status);
      expect((await post(json)).status).toBe(status);
    }
  });

  it("is told apart from the web app by its address", async () => {
    server = await startServer([antigravity()]);
    const post = async (origin: string) => {
      const { status } = await fetch(`http://${base}/api/conversations`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-host": "192.168.1.23:3070",
          origin,
        },
        body: "{}",
      });
      return status;
    };
    // Porta takes this one. There is only no Antigravity.
    expect(await post("http://192.168.1.23:3070")).toBe(503);
    expect(await post("http://192.168.1.23:8000")).toBe(403);
    // It may not read the answer either.
    const { headers } = await fetch(`http://${base}/api/health`, {
      headers: { origin: "http://192.168.1.23:8000" },
    });
    expect(headers.get("access-control-allow-origin")).toBeNull();
  });
});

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

describe("a Porta that asks for its access token", () => {
  const COOKIE = { cookie: "theme=dark; porta_access=a%20token%2F1" };

  it("tells others only that it is there", async () => {
    server = await startServer([antigravity()], { accessToken: "a token/1" });
    for (const wrong of [
      {},
      { cookie: "porta_access=another" },
      { cookie: "porta_access=%E0%A4%A" },
      { authorization: "Bearer a" },
      { authorization: "Basic a token/1" },
    ] as Record<string, string>[]) {
      headers = wrong;
      for (const [method, path] of [
        ["GET", "threads"],
        ["GET", "sessions"],
        ["GET", "push"],
        ["GET", "conversations"],
        ["GET", "models"],
        ["GET", "files?uri=x.png"],
        ["POST", "conversations"],
        ["POST", "rpc/GetAllCascadeTrajectories"],
      ]) {
        const body = method === "POST" ? {} : undefined;
        await expect(call(method, `/api/${path}`, body)).rejects.toMatchObject({
          status: 401,
        });
      }
      // A program that watches Porta needs no more than that.
      expect(await call("GET", "/api/health")).toEqual({
        status: "ok",
        languageServers: [],
      });
    }
  });

  it.each([
    ["the cookie of the web app", COOKIE, ""],
    ["a header", { authorization: "Bearer a token/1" }, ""],
    ["the address", {}, "access_token=a%20token%2F1"],
  ])("answers when it comes in %s", async (_name, known, query) => {
    server = await startServer([antigravity()], { accessToken: "a token/1" });
    headers = known as Record<string, string>;
    expect(await call("GET", `/api/threads?${query}`)).toEqual({
      threads: [],
      projects: [],
    });
    expect(await call("GET", `/api/health?${query}`)).toMatchObject({
      contractVersion: 1,
    });
    // There is only no Antigravity.
    await expect(call("GET", `/api/models?${query}`)).rejects.toMatchObject({
      status: 503,
    });
    const lines = Object.entries(known).map(
      ([key, value]) => `${key}: ${value}`,
    );
    expect(await upgrade(`/api/threads/th_1/ws?${query}`, lines)).toBe(
      "HTTP/1.1 404 Not Found",
    );
    expect(await upgrade(`/api/conversations/c-1/ws?${query}`, lines)).toMatch(
      / 101 /,
    );
  });

  it("opens no WebSocket without it", async () => {
    server = await startServer([antigravity()], { accessToken: "a token/1" });
    for (const path of ["threads/th_1/ws", "conversations/c-1/ws"]) {
      expect(await upgrade(`/api/${path}`)).toBe("HTTP/1.1 401 Unauthorized");
    }
  });

  it("lets another machine in with the token of that machine", async () => {
    server = await startServer([], { accessToken: "a token/1" });
    headers = COOKIE;
    const codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
    await connectMachine("laptop", codex);
  });

  it("answers nobody when it was not told which one", async () => {
    server = await startServer([], { accessToken: "" });
    headers = { cookie: "porta_access=" };
    await expect(call("GET", "/api/threads")).rejects.toMatchObject({
      status: 401,
    });
  });
});

describe("the one-to-one conversations with Antigravity", () => {
  const instance = { pid: 1, httpsPort: 2, source: "process" } as LSInstance;
  const paths = [
    "GET /api/conversations",
    "POST /api/conversations",
    "GET /api/models",
    "GET /api/workspaces",
    "POST /api/rpc/GetAllCascadeTrajectories",
  ];
  const statusOf = async (request: string) => {
    const [method, path] = request.split(" ");
    const { status } = await fetch(`http://${base}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "POST" ? "{}" : undefined,
    });
    return status;
  };

  it("are not there when PORTA_AGENTS leaves Antigravity out", async () => {
    vi.mocked(discovery.getInstances).mockResolvedValue([instance]);
    server = await startServer([
      new ScriptedAdapter({ id: "codex", name: "Codex" }),
    ]);
    for (const path of paths) expect(await statusOf(path)).toBe(404);
    expect(await call("GET", "/api/health")).toMatchObject({
      status: "ok",
      languageServers: [],
    });
    expect(await upgrade("/api/conversations/c-1/ws")).toBe("");
  });

  it("are there next to the shared threads otherwise", async () => {
    vi.mocked(discovery.getInstances).mockResolvedValue([instance]);
    server = await startServer([antigravity()]);
    for (const path of paths) expect(await statusOf(path)).not.toBe(404);
    expect(await call("GET", "/api/health")).toMatchObject({
      languageServers: [{ pid: 1 }],
    });
    expect(await upgrade("/api/conversations/c-1/ws")).toMatch(/ 101 /);
  });
});

describe("notifications", () => {
  let pushes: FakePushService;
  let phone: FakeBrowser;
  let computer: FakeBrowser;

  beforeEach(() => {
    pushes = new FakePushService();
    [phone, computer] = [new FakeBrowser(), new FakeBrowser()];
  });

  afterEach(() => vi.unstubAllGlobals());

  /** Switches them on in both browsers. */
  async function subscribeBoth(): Promise<void> {
    for (const { subscription } of [phone, computer])
      await call("POST", "/api/push/subscribe", {
        ...subscription,
        isNew: true,
      });
  }

  /** Somebody at the computer looks at the page with this WebSocket. */
  async function lookAt(path: string): Promise<void> {
    const socket = new WebSocket(`ws://${base}${path}`);
    closing.push(() => socket.terminate());
    await once(socket, "open");
    computer.showPage(socket);
    socket.ping(); // The answer comes after Porta has read all of that.
    await once(socket, "pong");
  }

  /** Waits until Porta is done with this many notifications. */
  const waitForNotices = (count: number) =>
    vi.waitFor(() => {
      const lines = vi.mocked(console.log).mock.calls.map(([line]) => line);
      const done = lines.filter((line) => /^\[push\] porta:.*sent/.test(line));
      expect(done).toHaveLength(count);
    }, 5_000);

  it("tell about an agent on another machine wherever nobody sees it", async () => {
    const claude = new ScriptedAdapter({
      id: "claude-code",
      name: "Claude Code",
      script: async ({ ask }) => {
        await ask({
          id: "r1",
          kind: "command",
          title: "Run this command?",
          subject: "pnpm test",
          options: [{ id: "yes", intent: "allow", label: "Allow" }],
        });
        return "All green.";
      },
    });
    server = await startServer();
    const laptop = await connectMachine("laptop", claude);
    await subscribeBoth();
    const { thread } = await call<CreateThreadResponse>(
      "POST",
      "/api/threads",
      {
        project: PROJECT,
        agents: [{ environmentId: laptop, adapterId: "claude-code" }],
      },
    );
    await lookAt(`/api/threads/${thread.id}/ws?after=0`);

    const path = `/api/threads/${thread.id}`;
    const message = { text: "Run the tests.", clientMessageId: "m-1" };
    const notify = vi.spyOn(Notifier.prototype, "notify");
    await call("POST", `${path}/messages`, message);
    await waitForNotices(1);
    const isStillNews = notify.mock.lastCall![2]!;
    expect(isStillNews()).toBe(true);
    const { approvals } = await call<ThreadResponse>("GET", path);
    const answer = `${path}/approvals/${approvals[0].id}`;
    await call("POST", answer, { response: { optionId: "yes" } });
    expect(isStillNews()).toBe(false);
    await waitForNotices(2);

    const navigate = `https://porta.example/porta/${thread.id}`;
    expect(pushes.shownBy(phone)).toMatchObject([
      { title: "Claude Code needs approval", body: "pnpm test", navigate },
      { title: "Claude Code job finished", body: "All green.", navigate },
    ]);
    expect(pushes.shownBy(computer)).toEqual([]);
  });

  async function startLanguageServer(): Promise<FakeLanguageServer> {
    const languageServer = new FakeLanguageServer();
    await languageServer.start();
    closing.push(() => languageServer.stop());
    vi.mocked(discovery.getInstances).mockResolvedValue([
      languageServer.instance!,
    ]);
    return languageServer;
  }

  /** The chats that Porta looks at. No page is open there. */
  const followedIn = (languageServer: FakeLanguageServer) =>
    languageServer
      .bodiesOf("GetCascadeTrajectorySteps")
      .map(({ cascadeId }) => cascadeId);

  const ASKS = {
    kind: "ask_command",
    command: "pnpm test",
    allowed: "Yes.",
    denied: "No.",
  } as const;

  it("tell about a one-to-one conversation in the same way", async () => {
    const languageServer = await startLanguageServer();
    const { id } = languageServer.addConversation();
    server = await startServer([antigravity()]);
    await subscribeBoth();
    await lookAt(`/api/conversations/${id}/ws`);

    languageServer.next(ASKS);
    await call("POST", `/api/conversations/${id}/messages`, {
      items: [{ text: "Run the tests." }],
      model: "MODEL_LARGE",
    });
    await waitForNotices(1);
    expect(pushes.shownBy(phone)).toMatchObject([
      { title: "Porta needs approval", body: "pnpm test" },
    ]);
    expect(pushes.shownBy(computer)).toEqual([]);
  });

  it("tell what Antigravity goes on with while Porta starts again", async () => {
    const languageServer = await startLanguageServer();
    const alone = languageServer.addConversation();
    const shared = languageServer.addConversation();
    const newAdapter = () => {
      const adapter = antigravity();
      adapter.addSession({ id: shared.id });
      return adapter;
    };
    server = await startServer([newAdapter()]);
    await subscribeBoth();
    const agent = { environmentId: "local", adapterId: "antigravity" };
    await call("POST", "/api/threads", {
      agents: [{ ...agent, nativeSessionId: shared.id }],
    });

    const question = gate();
    for (const { id } of [alone, shared]) {
      languageServer.next(async (agent) => {
        await question.opened;
        await agent.ask({ metadata: { toolSummary: "Run the tests" } });
      });
      languageServer.write(id, "Test it.");
    }
    await vi.waitFor(() => {
      for (const { status } of [alone, shared])
        expect(status).toBe("CASCADE_RUN_STATUS_RUNNING");
    });
    await server.close();
    server = await startServer([newAdapter()]);
    const followed = () => followedIn(languageServer);
    await vi.waitFor(() => expect(followed()).toContain(alone.id));
    question.open();
    await waitForNotices(1);
    expect(pushes.shownBy(phone)).toMatchObject([
      {
        title: "Porta needs your answer",
        body: "Run the tests",
        navigate: `https://porta.example/unknown/${alone.id}`,
      },
    ]);
    // The other one belongs to its thread.
    expect(followed()).not.toContain(shared.id);
  });

  it("tell about a chat that was at work before anybody wanted them", async () => {
    const languageServer = await startLanguageServer();
    const chat = languageServer.addConversation();
    const question = gate();
    languageServer.next(async (agent) => {
      await question.opened;
      await agent.ask({ metadata: { toolSummary: "Run the tests" } });
    });
    languageServer.write(chat.id, "Test it.");
    await vi.waitFor(() =>
      expect(chat.status).toBe("CASCADE_RUN_STATUS_RUNNING"),
    );
    server = await startServer([antigravity()]);
    await subscribeBoth();
    await vi.waitFor(() =>
      expect(followedIn(languageServer)).toContain(chat.id),
    );
    question.open();
    await waitForNotices(1);
    expect(pushes.shownBy(phone)).toHaveLength(1);
  });

  it("come from the server that has the threads, even without Antigravity", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const resume = vi
      .spyOn(ChatFollower.prototype, "resume")
      .mockRejectedValue(new Error("Antigravity is not running."));
    server = await startServer([antigravity()]);
    expect(resume).toHaveBeenCalledOnce();
    const second = await startServer([antigravity()]);
    closing.push(() => second.close());
    expect(resume).toHaveBeenCalledOnce();
  });
});

describe("a list of machines that cannot be read", () => {
  const list = () => call<EnvironmentsResponse>("GET", "/api/environments");
  const reason = expect.stringMatching(
    /Porta cannot read .*environments\.json/,
  );
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("does not stop anything else", async () => {
    const file = join(dataFolder, "environments.json");
    writeFileSync(file, "{");
    server = await startServer([antigravity()]);
    expect(await call("GET", "/api/health")).toMatchObject({ status: "ok" });
    expect(await call("GET", "/api/threads")).toEqual({
      threads: [],
      projects: [],
    });
    expect(await upgrade("/api/conversations/c-1/ws")).toMatch(/ 101 /);

    expect(await list()).toEqual({
      environments: [expect.objectContaining({ name: "desktop" })],
      problem: reason,
    });
    const refusal = { status: 503, message: reason };
    await expect(
      call("POST", "/api/environments", { name: "laptop" }),
    ).rejects.toMatchObject(refusal);
    await expect(
      call("DELETE", "/api/environments/env_0000000000000000"),
    ).rejects.toMatchObject(refusal);
    expect(readFileSync(file, "utf8")).toBe("{");
    expect(error).toHaveBeenCalledOnce();

    writeFileSync(file, '{"environments":[]}');
    await call("POST", "/api/environments", { name: "laptop" });
    const { environments, problem } = await list();
    expect(environments.map(({ name }) => name)).toEqual(["desktop", "laptop"]);
    expect(problem).toBeUndefined();
  });

  it("does not stop anything else when it is the whole folder", async () => {
    rmSync(dataFolder, { recursive: true });
    writeFileSync(dataFolder, "");
    server = await startServer([antigravity()]);
    expect(await call("GET", "/api/health")).toMatchObject({ status: "ok" });
    expect(await upgrade("/api/conversations/c-1/ws")).toMatch(/ 101 /);
    expect(await list()).toMatchObject({ environments: [{ name: "desktop" }] });
    await expect(
      call("POST", "/api/environments", { name: "laptop" }),
    ).rejects.toMatchObject({ status: 503 });
  });
});

describe("a WebSocket request", () => {
  it.each([
    ["a path that nobody handles", "/api/nothing/ws", ""],
    ["a URL that cannot be parsed", "http://[", ""],
    ["an unknown thread", "/api/threads/th_none/ws", "HTTP/1.1 404 Not Found"],
    [
      "a machine without a token",
      "/api/environments/connect",
      "HTTP/1.1 401 Unauthorized",
    ],
  ])("is refused for %s", async (_name, target, answer) => {
    server = await startServer();
    await expect(upgrade(target)).resolves.toBe(answer);
    await expect(call("GET", "/api/threads")).resolves.toEqual({
      threads: [],
      projects: [],
    });
  });

  it("is refused from a website that Porta does not know", async () => {
    server = await startServer([antigravity()]);
    const from = (origin: string, ...more: string[]) =>
      upgrade("/api/conversations/c-1/ws", [`Origin: ${origin}`, ...more]);
    expect(await from("https://evil.example")).toBe("HTTP/1.1 403 Forbidden");
    expect(await from("https://porta.example.com")).toMatch(/ 101 /);

    const asked = "X-Forwarded-Host: localhost:4000";
    expect(await from("http://localhost:4000", asked)).toMatch(/ 101 /);
    expect(await from("http://localhost:8000", asked)).toMatch(/ 403 /);
  });

  it("is refused before anybody looks for the thread", async () => {
    server = await startServer();
    const from = (origin: string) =>
      upgrade("/api/threads/th_none/ws", [`Origin: ${origin}`]);
    expect(await from("https://evil.example")).toBe("HTTP/1.1 403 Forbidden");
    expect(await from("https://porta.example.com")).toMatch(/ 404 /);
  });
});
