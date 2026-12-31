/** Shared threads as a browser sees them: over HTTP and WebSocket. */

import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import type {
  CreateThreadResponse,
  ParticipantResponse,
  SessionsResponse,
  ThreadFrame,
  ThreadResponse,
} from "../../contract/index.js";
import type { ThreadHub } from "../../hub/thread-hub.js";
import { Presence } from "../../push/presence.js";
import { FakeBrowser } from "../../testing/fake-browser.js";
import { CuttableLink, HubLab } from "../../testing/hub-harness.js";
import { picture, upload } from "../../testing/pictures.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import { createThreadSocket, type ThreadSocket } from "../../thread-socket.js";
import { handleUpgrades, refuseOtherPages } from "../../upgrade.js";
import { guardChanges } from "../guard.js";
import { sessionRoutes } from "../sessions.js";
import { threadRoutes } from "../threads.js";

const ORIGIN = "https://porta.example.com";
const isOwnPage = ({ origin }: IncomingHttpHeaders) =>
  !origin || origin === ORIGIN;

let lab: HubLab;
let hub: ThreadHub;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
let laptop: CuttableLink;
let laptopCodex: ScriptedAdapter;
let server: Server;
let socket: ThreadSocket;
let presence: Presence;
let base: string;
const clients: WebSocket[] = [];

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  laptopCodex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  laptop = new CuttableLink(laptopCodex);
  const started = await lab.start({ local: [codex, claude], laptop: [laptop] });
  hub = started.hub;

  const app = new Hono();
  app.use("*", guardChanges(isOwnPage));
  app.route("/api/threads", threadRoutes(hub));
  app.route("/api/sessions", sessionRoutes(started.directory, hub));
  server = createAdaptorServer({ fetch: app.fetch }) as Server;
  presence = new Presence(300);
  socket = createThreadSocket(hub, presence);
  handleUpgrades(server, [refuseOtherPages(isOwnPage), socket.handleUpgrade]);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  socket.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  lab.dispose();
});

function call(
  method: string,
  path: string,
  body?: unknown,
  headers = {},
): Promise<Response> {
  return fetch(`http://${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function createThread(): Promise<string> {
  const response = await call("POST", "/api/threads", {
    agents: [
      { environmentId: "local", adapterId: "codex" },
      { environmentId: "local", adapterId: "claude" },
    ],
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as CreateThreadResponse).thread.id;
}

const read = async (id: string): Promise<ThreadResponse> =>
  (await call("GET", `/api/threads/${id}`)).json() as Promise<ThreadResponse>;

it("validates board mutations and starts only one run for competing starts", async () => {
  const id = await createThread();
  const before = await read(id);
  const driverId = before.thread.participants[1].id;
  const route = "/api/threads/" + id + "/tasks";
  const fields = { title: "API", paths: [], dependsOn: [], driverId };
  const post = (body: unknown) => call("POST", route, body);
  expect(
    (await post({ action: "create", fields: { ...fields, paths: 1 } })).status,
  ).toBe(400);
  expect((await post({ action: "create", fields })).status).toBe(200);
  const task = (await read(id)).tasks![0];
  const start = () =>
    call("POST", route + "/start", {
      id: task.id,
      revision: task.revision,
      role: "driver",
      participantId: driverId,
      text: "Check the API.",
      clientMessageId: randomUUID(),
    });
  const results = await Promise.all([start(), start()]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  const after = await read(id);
  expect(after.runs).toHaveLength(1);
  expect(after.runs[0].taskId).toBe(task.id);
});

/** Follows a thread like a browser tab does. */
function follow(id: string, after: number, headers = {}) {
  const ws = new WebSocket(`ws://${base}/api/threads/${id}/ws?after=${after}`, {
    headers,
  });
  clients.push(ws);
  const frames: ThreadFrame[] = [];
  ws.on("message", (data) =>
    frames.push(JSON.parse(String(data)) as ThreadFrame),
  );
  const refused = new Promise<number>((resolve) => {
    ws.on("unexpected-response", (_req, response) =>
      resolve(response.statusCode ?? 0),
    );
  });
  const closed = new Promise<void>((resolve) =>
    ws.on("close", () => resolve()),
  );
  ws.on("error", () => {});
  const texts = () =>
    frames.flatMap((frame) =>
      frame.type === "event" && frame.event.type === "message.saved"
        ? [frame.event.message.text]
        : [],
    );
  return { ws, frames, texts, refused, closed };
}

const post = (id: string, text: string) =>
  call("POST", `/api/threads/${id}/messages`, {
    text,
    clientMessageId: randomUUID(),
  });

describe("the REST API", () => {
  it("carries a conversation from the first message to the answer", async () => {
    const id = await createThread();
    codex.script = () => "Hello.";
    expect((await post(id, "@codex hi")).status).toBe(200);
    await vi.waitFor(async () => {
      expect((await read(id)).messages.map(({ text }) => text)).toEqual([
        "@codex hi",
        "Hello.",
      ]);
    });
    expect(await read(id)).toMatchObject({
      contractVersion: 1,
      hasMoreMessages: false,
    });

    const listed = (await (await call("GET", "/api/threads")).json()) as {
      threads: { id: string; lastMessage: unknown }[];
    };
    expect(listed.threads).toMatchObject([
      { id, lastMessage: { preview: "Hello." } },
    ]);
  });

  it("finds threads by title, project and what was said", async () => {
    const id = await createThread();
    codex.script = () =>
      `${"Long story. ".repeat(20)}The needle is here. The end.`;
    await post(id, "@codex tell me");
    await call("POST", "/api/threads", {
      title: "Ideas",
      agents: [
        { environmentId: "local", adapterId: "codex", cwd: "/work/website" },
      ],
    });
    await vi.waitFor(async () =>
      expect((await read(id)).messages).toHaveLength(2),
    );
    const search = async (q: string) =>
      (await (await call("GET", `/api/threads?q=${q}`)).json()) as {
        threads: { id: string; snippet?: string }[];
      };
    const { threads } = await search("NEEDLE");
    expect(threads.map((thread) => thread.id)).toEqual([id]);
    expect(threads[0].snippet).toMatch(/^….*The needle is here\. The end\.$/);
    expect((await search("nowhere")).threads).toEqual([]);
    for (const text of ["idea", "Website"]) {
      expect((await search(text)).threads).toMatchObject([{ title: "Ideas" }]);
    }
  });

  it("takes a model by the name that people see", async () => {
    const model = "Gemini 3.1 Pro (High)";
    const agent = { environmentId: "local", adapterId: "codex", model };
    const created = await call("POST", "/api/threads", { agents: [agent] });
    expect(created.status).toBe(201);
    const { thread } = (await created.json()) as CreateThreadResponse;
    const participant = thread.participants.find((one) => one.agent)!;
    expect(participant.agent?.model).toBe(model);

    const changed = await call(
      "PATCH",
      `/api/threads/${thread.id}/participants/${participant.id}`,
      { model: "GPT-6 (Medium), fast" },
    );
    expect(await changed.json()).toMatchObject({
      participant: { agent: { model: "GPT-6 (Medium), fast" } },
    });
  });

  it("sets, changes and clears a participant's effort without accepting arbitrary arguments", async () => {
    const agent = {
      environmentId: "local",
      adapterId: "codex",
      model: "large",
      effort: "high",
    };
    const created = await call("POST", "/api/threads", { agents: [agent] });
    const { thread } = (await created.json()) as CreateThreadResponse;
    const participant = thread.participants.find((p) => p.agent)!;
    expect(participant.agent?.effort).toBe("high");
    const path = `/api/threads/${thread.id}/participants/${participant.id}`;
    const change = async (fields: object) => {
      const result = await call("PATCH", path, fields);
      expect(result.status).toBe(200);
      return ((await result.json()) as ParticipantResponse).participant.agent;
    };
    expect(await change({ effort: "xhigh" })).toMatchObject({
      model: "large",
      effort: "xhigh",
    });
    expect((await call("PATCH", path, { effort: "--help" })).status).toBe(400);
    expect(await change({ access: "ask" })).toMatchObject({ effort: "xhigh" });
    expect(await change({ effort: null })).not.toHaveProperty("effort");
    expect(await change({ model: "other", effort: "low" })).toMatchObject({
      effort: "low",
    });
    expect(await change({ model: "small" })).not.toHaveProperty("effort");
  });

  it("explains what is wrong with a request", async () => {
    const id = await createThread();
    const wrong = async (method: string, path: string, body?: unknown) => {
      const response = await call(method, path, body);
      return [
        response.status,
        ((await response.json()) as { error: string }).error,
      ];
    };
    expect(
      await wrong("POST", `/api/threads/${id}/messages`, { text: 5 }),
    ).toEqual([400, "text must be text."]);
    expect(
      await wrong("POST", "/api/threads", {
        agents: [{ environmentId: "local" }],
      }),
    ).toEqual([400, "agents[0].adapterId must be a valid ID or name."]);
    expect(
      await wrong("POST", `/api/threads/${id}/participants`, {
        environmentId: "local",
        adapterId: "codex",
        model: "--dangerously-skip-permissions",
        share: { mode: "none" },
      }),
    ).toEqual([400, "model must be a valid ID or name."]);
    expect(
      await wrong("POST", `/api/threads/${id}/discussion`, { action: "go" }),
    ).toEqual([
      400,
      "action must be one of: start, change, pause, newMessages, resume, resumePrevious, stop.",
    ]);
    expect(
      await wrong("POST", `/api/threads/${id}/discussion`, {
        action: "start",
        open: "yes",
        maxTurns: 3,
      }),
    ).toEqual([400, "open must be true or false."]);
    expect(await wrong("GET", "/api/threads/th_unknown0000")).toEqual([
      404,
      "Porta could not find this thread.",
    ]);
    expect(await wrong("GET", `/api/threads/${id}?limit=many`)).toEqual([
      400,
      "limit must be a whole number.",
    ]);
  });

  it("refuses changes that another website could cause", async () => {
    const id = await createThread();
    const path = `/api/threads/${id}/messages`;
    const body = { text: "@codex hi", clientMessageId: randomUUID() };
    const foreign = await call("POST", path, body, {
      origin: "https://evil.example",
    });
    expect(foreign.status).toBe(403);
    // A form or a "simple" request can be sent without asking the browser.
    const form = await call("POST", path, body, {
      "content-type": "text/plain",
    });
    expect(form.status).toBe(415);
    const remove = await call("DELETE", `/api/threads/${id}`, undefined, {
      origin: "https://evil.example",
    });
    expect(remove.status).toBe(403);
    expect((await read(id)).messages).toEqual([]);
    expect((await call("POST", path, body, { origin: ORIGIN })).status).toBe(
      200,
    );
  });

  it("refuses a request that is too large", async () => {
    const id = await createThread();
    expect((await post(id, "x".repeat(6 * 1024 * 1024))).status).toBe(413);
  });

  it("takes pictures with a message and shows them again", async () => {
    const id = await createThread();
    const pictures = [
      picture("plan", { size: 1024 * 1024 }),
      picture("photo", { size: 1024 * 1024, type: "webp" }),
    ];
    const posted = await call("POST", `/api/threads/${id}/messages`, {
      text: "@codex " + "ü".repeat(90_000),
      clientMessageId: randomUUID(),
      images: upload(...pictures),
    });
    expect(posted.status).toBe(200);
    const [{ images = [] }] = (await read(id)).messages;
    expect(images).toMatchObject([
      { mimeType: "image/png", bytes: 1024 * 1024 },
      { mimeType: "image/webp", bytes: 1024 * 1024 },
    ]);
    for (const [index, { id: imageId, mimeType }] of images.entries()) {
      const path = `/api/threads/${id}/images/${imageId}`;
      const response = await call("GET", path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(mimeType);
      // Whatever it is, no browser may take it for a web page.
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("cache-control")).toMatch(/^private,/);
      const data = Buffer.from(await response.arrayBuffer());
      expect(data.equals(pictures[index])).toBe(true);
    }
  });

  it("says why it does not take or find a picture", async () => {
    const id = await createThread();
    const wrong = async (images: unknown) => {
      const response = await call("POST", `/api/threads/${id}/messages`, {
        text: "@codex look",
        clientMessageId: randomUUID(),
        images,
      });
      return [response.status, await response.json()];
    };
    expect(await wrong(["data"])).toEqual([
      400,
      { code: "invalid", error: "images[0] must be an object." },
    ]);
    expect(await wrong(upload(Buffer.from("no picture")))).toEqual([
      400,
      {
        code: "invalid",
        error: "Porta takes pictures as PNG, JPEG, GIF and WebP.",
      },
    ]);
    for (const imageId of [
      `${"0".repeat(32)}.png`,
      "..%2Fevents.jsonl",
      "events.jsonl",
    ]) {
      const response = await call(
        "GET",
        `/api/threads/${id}/images/${imageId}`,
      );
      expect(response.status).toBe(404);
    }
    expect((await read(id)).messages).toEqual([]);
  });

  it("lets agents join in by themselves, and changes how much", async () => {
    const id = await createThread();
    const discuss = (body: object) =>
      call("POST", `/api/threads/${id}/discussion`, body);
    const settings = { open: true, maxTurns: 3 };
    const started = await discuss({ action: "start", ...settings });
    expect(started.status).toBe(200);
    const { discussion } = (await read(id)).thread;
    expect(discussion).toMatchObject({ ...settings, status: "active" });

    const others = {
      open: true,
      maxTurns: 5,
      tokenBudget: 9,
      minConfidence: 0,
    };
    const changed = await discuss({ action: "change", ...others });
    expect(changed.status).toBe(200);
    expect((await read(id)).thread.discussion).toEqual({
      ...discussion,
      ...others,
    });
  });

  it("only accepts a single limit for ordinary discussions and an optional duration for goals", async () => {
    const id = await createThread();
    const start = (settings: object) =>
      call("POST", `/api/threads/${id}/discussion`, {
        action: "start",
        ...settings,
      });
    for (const invalid of [
      {},
      { maxTurns: 1, durationMinutes: 480 },
      { durationMinutes: 0 },
      { durationMinutes: 1441 },
      { durationMinutes: 0.5 },
      { goal: " " },
    ]) {
      expect((await start(invalid)).status).toBe(400);
    }
    expect((await start({ durationMinutes: 480 })).status).toBe(200);
    const { discussion } = (await read(id)).thread;
    expect(discussion?.endsAt).toBeDefined();
    expect(discussion?.maxTurns).toBeUndefined();
  });

  it("answers an approval, stops a run and controls a discussion", async () => {
    const id = await createThread();
    codex.script = async ({ ask, signal }) => {
      await ask({
        id: "1",
        kind: "command",
        title: "Allow?",
        options: [{ id: "yes", intent: "allow", label: "Allow" }],
      });
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject()),
      );
      return "";
    };
    await call("POST", `/api/threads/${id}/discussion`, {
      action: "start",
      maxTurns: 3,
    });
    await post(id, "@codex go");
    const approval = await vi.waitFor(async () => {
      const [found] = (await read(id)).approvals;
      expect(found).toBeDefined();
      return found;
    });
    const answer = await call(
      "POST",
      `/api/threads/${id}/approvals/${approval.id}`,
      {
        response: { optionId: "yes" },
      },
    );
    expect(answer.status).toBe(200);
    const cancel = await call(
      "POST",
      `/api/threads/${id}/runs/${approval.runId}/cancel`,
      {},
    );
    expect(cancel.status).toBe(200);
    await vi.waitFor(async () => {
      expect((await read(id)).runs).toMatchObject([{ status: "canceled" }]);
    });
    await call("POST", `/api/threads/${id}/discussion`, { action: "stop" });
    const after = await read(id);
    expect(after.approvals).toMatchObject([{ status: "allowed" }]);
    expect(after.thread.discussion).toMatchObject({ status: "ended" });
  });
});

describe("the WebSocket", () => {
  it("delivers what a client missed, then every change", async () => {
    const id = await createThread();
    codex.script = () => "First answer.";
    await post(id, "@codex one");
    await vi.waitFor(async () =>
      expect((await read(id)).messages).toHaveLength(2),
    );
    const { seq } = await read(id);

    codex.script = () => "Second answer.";
    await post(id, "@codex two");
    await vi.waitFor(async () =>
      expect((await read(id)).messages).toHaveLength(4),
    );
    const phone = follow(id, seq);
    await vi.waitFor(() =>
      expect(phone.texts()).toEqual(["@codex two", "Second answer."]),
    );

    codex.script = () => "Third answer.";
    await post(id, "@codex three");
    await vi.waitFor(() =>
      expect(phone.texts().slice(2)).toEqual(["@codex three", "Third answer."]),
    );
    const numbers = phone.frames.flatMap((frame) =>
      frame.type === "event" ? [frame.event.seq] : [],
    );
    expect(numbers).toEqual(numbers.map((_, index) => seq + 1 + index));
  });

  it("refuses foreign origins, unknown threads and bad positions", async () => {
    const id = await createThread();
    expect(
      await follow(id, 0, { origin: "https://evil.example" }).refused,
    ).toBe(403);
    expect(await follow("th_unknown0000", 0).refused).toBe(404);
    expect(await follow(id, Number.NaN).refused).toBe(400);
    hub.stop();
  });

  it("brings a client up to date, however much an agent has done", async () => {
    const id = await createThread();
    const output = "x".repeat(1024 * 1024);
    let finish = (_text: string) => {};
    codex.script = ({ activity }) => {
      for (let step = 1; step <= 12; step++)
        activity(`${step}`, { kind: "command", command: "make", output });
      return new Promise((resolve) => (finish = resolve));
    };
    await post(id, "@codex build it.");
    await vi.waitFor(async () =>
      expect((await read(id)).activity).toHaveLength(12),
    );
    const client = follow(id, 0);
    await vi.waitFor(() =>
      expect(client.frames.at(-1)).toMatchObject({ type: "draft" }),
    );
    finish("Built.");
    await vi.waitFor(() => expect(client.texts()).toContain("Built."));
  });

  it("knows which browser has the thread in front of somebody", async () => {
    const id = await createThread();
    const endpoint = `https://wns2.notify.windows.com/${"x".repeat(1_900)}`;
    const browser = new FakeBrowser({ endpoint });
    const isInFront = (expected: boolean) =>
      vi.waitFor(async () =>
        expect(await presence.isAt(id, endpoint)).toBe(expected),
      );
    const [one, two] = [follow(id, 0), follow(id, 0)];
    await vi.waitFor(() => {
      expect(one.frames).not.toEqual([]);
      expect(two.frames).not.toEqual([]);
    });
    await isInFront(false);

    const lookAway = browser.showPage(one.ws);
    await isInFront(true);
    lookAway();
    await isInFront(false);

    browser.showPage(two.ws);
    await isInFront(true);
    two.ws.terminate();
    await isInFront(false);
  });

  it("ends when the thread is deleted", async () => {
    const id = await createThread();
    const tab = follow(id, 0);
    await vi.waitFor(() => expect(tab.frames.length).toBeGreaterThan(0));
    expect((await call("DELETE", `/api/threads/${id}`)).status).toBe(200);
    await tab.closed;
    expect(tab.frames.at(-1)).toEqual({ type: "deleted" });
  });

  it("tells a client with an impossible position to start over", async () => {
    const id = await createThread();
    const tab = follow(id, 9_999);
    await tab.closed;
    expect(tab.frames).toEqual([{ type: "reset" }]);
  });
});

describe("the list of sessions", () => {
  const list = async (query: string): Promise<SessionsResponse> =>
    (
      await call("GET", `/api/sessions?${query}`)
    ).json() as Promise<SessionsResponse>;

  beforeEach(() => {
    codex.addSession({
      id: "same-id",
      title: "Cache",
      cwd: "/work/porta",
      updatedAt: "2026-01-02T00:00:00.000Z",
      turns: [{ prompt: "Design the cache.", answer: "LRU." }],
    });
    claude.addSession({
      id: "c-1",
      title: "Other project",
      cwd: "/work/other",
      updatedAt: "2026-01-03T00:00:00.000Z",
    });
    laptopCodex.addSession({
      id: "same-id",
      title: "Laptop",
      cwd: "/home/dev/porta",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });
  const titles = ({ sessions }: SessionsResponse) =>
    sessions.map(({ title }) => title);

  it("covers every agent and machine, newest first", async () => {
    const all = await list("");
    expect(titles(all)).toEqual(["Other project", "Cache", "Laptop"]);
    expect(all).toMatchObject({ problems: [], truncated: false });
  });

  it("can be narrowed by project, machine, agent and text", async () => {
    expect(titles(await list("project=porta"))).toEqual(["Cache", "Laptop"]);
    expect(titles(await list("environment=laptop"))).toEqual(["Laptop"]);
    expect(titles(await list("agent=claude"))).toEqual(["Other project"]);
    expect(titles(await list("q=lru"))).toEqual(["Cache"]);
    expect(await list("limit=1")).toMatchObject({
      sessions: [{ title: "Other project" }],
      truncated: true,
    });
  });

  it("names the thread of the right one of two equal IDs", async () => {
    const response = await call("POST", "/api/threads", {
      agents: [
        {
          environmentId: "laptop",
          adapterId: "codex",
          nativeSessionId: "same-id",
        },
      ],
    });
    const { thread } = (await response.json()) as CreateThreadResponse;
    const { sessions } = await list("project=porta");
    expect(sessions).toMatchObject([
      { environmentId: "local", nativeSessionId: "same-id" },
      {
        environmentId: "laptop",
        nativeSessionId: "same-id",
        threadId: thread.id,
      },
    ]);
    expect(sessions[0].threadId).toBeUndefined();
  });

  it("names an agent that a search has to do without", async () => {
    const problem = { environmentId: "local", adapterId: "claude" };
    claude.currentStatus = { state: "unavailable", detail: "Sign in first." };
    expect(await list("q=cache")).toMatchObject({
      sessions: [{ title: "Cache" }],
      problems: [{ ...problem, message: "Sign in first." }],
    });
    claude.currentStatus = { state: "unavailable" };
    expect(await list("q=cache")).toMatchObject({
      problems: [{ ...problem, message: "Claude Code is not available." }],
    });
    // Nobody looks for something here, and the list of environments says it.
    expect(await list("")).toMatchObject({ problems: [] });
  });

  it("still lists the others when one machine cannot answer", async () => {
    laptop.cut();
    expect(await list("project=porta")).toMatchObject({
      sessions: [{ title: "Cache" }],
      problems: [
        {
          environmentId: "laptop",
          adapterId: "codex",
          message: "The machine is offline.",
        },
      ],
    });
  });
});
