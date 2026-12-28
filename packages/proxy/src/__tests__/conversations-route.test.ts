import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LSInstance } from "../discovery.js";
import { RPCError } from "../rpc.js";
import { conversationSignals } from "../signals.js";
import { messageTracker } from "../message-tracker.js";
import { stepsToItems } from "../adapters/antigravity/items.js";
import type {
  ApprovalResponse,
  TranscriptItem,
  TranscriptPage,
} from "../contract/index.js";

const mockGetInstances = vi.fn<() => Promise<LSInstance[]>>();
const mockRpcCall = vi.fn<
  (method: string, body: unknown, inst: LSInstance) => Promise<unknown>
>();
const mockScanDiskConversations = vi.fn<
  (dirs?: string | string[]) => Promise<{ id: string; mtime: string }[]>
>();
const mockRpcForConversation = vi.fn();
const mockGetStepCount = vi.fn();

const conversationAffinity = new Map<string, string>();
const conversationInstanceAffinity = new Map<string, LSInstance>();

vi.mock("../routing.js", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    discovery: {
      getInstances: mockGetInstances,
      getInstance: async () => (await mockGetInstances())[0] ?? null,
    },
    rpc: { call: mockRpcCall },
    rpcForConversation: mockRpcForConversation,
    getStepCount: mockGetStepCount,
    conversationAffinity,
    conversationInstanceAffinity,
  };
});

vi.mock("../metadata.js", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    scanDiskConversations: mockScanDiskConversations,
  };
});

const { registerConversationRoutes } = await import("../routes/conversations.js");
const { startConversation } = await import("../adapters/antigravity/conversations.js");

const makeInstance = (overrides: Partial<LSInstance> = {}): LSInstance => ({
  pid: 1000 + Math.floor(Math.random() * 9000),
  httpsPort: 9000 + Math.floor(Math.random() * 1000),
  httpPort: 0,
  lspPort: 0,
  csrfToken: "test-csrf",
  source: "daemon" as const,
  ...overrides,
});

const follower = { follow: vi.fn(), forget: vi.fn() };

function app() {
  const hono = new Hono();
  registerConversationRoutes(hono, follower);
  return hono;
}

function post(path: string, body: unknown) {
  return app().request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Lets the Language Server answer with these steps. */
function serveSteps(steps: unknown[]) {
  mockGetStepCount.mockResolvedValue({ count: steps.length, instance: undefined });
  mockRpcForConversation.mockImplementation(async (_method, _id, { stepOffset }) => ({
    steps: steps.slice(stepOffset),
  }));
}

/** The conversations that were woken up while the task ran. */
async function activatedDuring(task: () => unknown): Promise<string[]> {
  const activated: string[] = [];
  const onActivate = (id: string) => activated.push(id);
  conversationSignals.on("activate", onActivate);
  try {
    await task();
  } finally {
    conversationSignals.off("activate", onActivate);
  }
  return activated;
}

const userInput = (text: string) => ({
  type: "CORTEX_STEP_TYPE_USER_INPUT",
  userInput: { items: [{ text }] },
});

describe("GET /api/conversations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    conversationAffinity.clear();
    conversationInstanceAffinity.clear();
    mockScanDiskConversations.mockResolvedValue([]);
  });

  it.each([
    { workspaceId: undefined },
    { workspaceId: "file_home_user_other", isHub: true },
  ])("keeps conversations of every project from a hub: %o", async (scope) => {
    const hubLS = makeInstance({ pid: 1, ...scope });
    mockGetInstances.mockResolvedValue([hubLS]);
    mockRpcCall.mockResolvedValue({
      trajectorySummaries: {
        "c-hub": {
          summary: "Hub conversation",
          stepCount: 9,
          lastModifiedTime: "2026-06-01T00:00:00.000Z",
          workspaces: [{ workspaceFolderAbsoluteUri: "file:///home/user/project" }],
        },
      },
    });

    const res = await app().request("/api/conversations");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(Object.keys(body.trajectorySummaries)).toEqual(["c-hub"]);
    expect(conversationAffinity.get("c-hub")).toBe("file_home_user_project");
  });

  it("still filters scoped LS conversations for workspaces not served by any running scoped LS", async () => {
    const scopedLS = makeInstance({
      pid: 2,
      workspaceId: "file_home_user_projectA",
    });
    mockGetInstances.mockResolvedValue([scopedLS]);
    mockRpcCall.mockResolvedValue({
      trajectorySummaries: {
        "c-other": {
          summary: "Other project",
          stepCount: 9,
          lastModifiedTime: "2026-06-01T00:00:00.000Z",
          workspaces: [{ workspaceFolderAbsoluteUri: "file:///home/user/projectB" }],
        },
      },
    });

    const res = await app().request("/api/conversations");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.trajectorySummaries).toEqual({});
  });

  it("normalizes workspaces from trajectoryMetadata for frontend consumers", async () => {
    const hubLS = makeInstance({ pid: 3, workspaceId: undefined });
    mockGetInstances.mockResolvedValue([hubLS]);
    mockRpcCall.mockResolvedValue({
      trajectorySummaries: {
        "c-meta": {
          summary: "Metadata-only workspace",
          stepCount: 9,
          lastModifiedTime: "2026-06-01T00:00:00.000Z",
          trajectoryMetadata: {
            workspaces: [
              { workspaceFolderAbsoluteUri: "file:///home/user/project" },
            ],
          },
        },
      },
    });

    const res = await app().request("/api/conversations");
    const body = await res.json();

    expect(body.trajectorySummaries["c-meta"].workspaces).toEqual([
      { workspaceFolderAbsoluteUri: "file:///home/user/project" },
    ]);
  });

  it("replaces only a title that comes from a prompt of Porta", async () => {
    mockGetInstances.mockResolvedValue([makeInstance()]);
    mockRpcCall.mockResolvedValue({
      trajectorySummaries: {
        "c-agent": {
          summary: "[porta 3eaee9] You are Antigravity 2 (@antigravity-2) in a shared thread with th",
          stepCount: 9,
        },
        "c-chat": { summary: "[porta proxy] Fix the build", stepCount: 9 },
        "c-untitled": { stepCount: 9 },
      },
    });

    const res = await app().request("/api/conversations");
    const { trajectorySummaries } = await res.json();

    expect(trajectorySummaries).toEqual({
      "c-agent": { summary: "Shared thread", stepCount: 9 },
      "c-chat": { summary: "[porta proxy] Fix the build", stepCount: 9 },
      "c-untitled": { stepCount: 9 },
    });
  });

  it("scans the conversation directory for the running Antigravity app data dir", async () => {
    const ideLS = makeInstance({ pid: 33, appDataDir: "antigravity-ide" });
    mockGetInstances.mockResolvedValue([ideLS]);
    mockRpcCall.mockResolvedValue({ trajectorySummaries: {} });

    const res = await app().request("/api/conversations");

    expect(res.status).toBe(200);
    const [[dirs]] = mockScanDiskConversations.mock.calls;
    expect(Array.isArray(dirs) ? dirs[0].replace(/\\/g, "/") : "").toMatch(
      /\/\.gemini\/antigravity-ide\/conversations$/,
    );
  });

  it("learns affinity before filtering inactive scoped workspace summaries", async () => {
    const scopedLS = makeInstance({
      pid: 4,
      workspaceId: "file_home_user_active",
    });
    mockGetInstances.mockResolvedValue([scopedLS]);
    mockScanDiskConversations.mockResolvedValue([
      { id: "c-inactive", mtime: "2026-06-01T00:00:00.000Z" },
    ]);
    mockRpcCall.mockImplementation(async (method) => {
      if (method === "GetAllCascadeTrajectories") {
        return {
          trajectorySummaries: {
            "c-inactive": {
              summary: "Inactive workspace",
              stepCount: 9,
              lastModifiedTime: "2026-06-01T00:00:00.000Z",
              workspaces: [
                { workspaceFolderAbsoluteUri: "file:///home/user/inactive" },
              ],
            },
          },
        };
      }
      return { steps: [] };
    });

    const res = await app().request("/api/conversations");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(conversationAffinity.get("c-inactive")).toBe(
      "file_home_user_inactive",
    );
    expect(body.trajectorySummaries["c-inactive"]).toMatchObject({
      _diskOnly: true,
      workspaces: [
        { workspaceFolderAbsoluteUri: "file:///home/user/inactive" },
      ],
    });
  });

  it("caps total returned conversations to 100 when LS returns > 100", async () => {
    const hubLS = makeInstance({ pid: 1, workspaceId: undefined });
    mockGetInstances.mockResolvedValue([hubLS]);

    const baseTime = new Date("2026-06-01T00:00:00.000Z").getTime();
    const trajectorySummaries: Record<string, Record<string, unknown>> = {};
    for (let i = 1; i <= 105; i++) {
      const timeStr = new Date(baseTime + i * 1000).toISOString();
      trajectorySummaries[`c-${i}`] = {
        summary: `Conv ${i}`,
        stepCount: 5,
        lastModifiedTime: timeStr,
        workspaces: [{ workspaceFolderAbsoluteUri: "file:///home/user/project" }],
      };
    }

    mockRpcCall.mockResolvedValue({ trajectorySummaries });

    const res = await app().request("/api/conversations");
    const body = await res.json();

    expect(res.status).toBe(200);
    const keys = Object.keys(body.trajectorySummaries);
    expect(keys).toHaveLength(100);

    expect(keys).not.toContain("c-1");
    expect(keys).not.toContain("c-5");
    expect(keys).toContain("c-6");
    expect(keys).toContain("c-105");
  });

  it("prioritizes a newer disk conversation and evicts older LS conversations when combined limit is exceeded", async () => {
    const hubLS = makeInstance({ pid: 1, workspaceId: undefined });
    mockGetInstances.mockResolvedValue([hubLS]);

    const trajectorySummaries: Record<string, Record<string, unknown>> = {};
    for (let i = 1; i <= 100; i++) {
      trajectorySummaries[`c-${i}`] = {
        summary: `Conv ${i}`,
        stepCount: 5,
        lastModifiedTime: "2026-06-01T00:00:00.000Z",
        workspaces: [{ workspaceFolderAbsoluteUri: "file:///home/user/project" }],
      };
    }
    mockRpcCall.mockImplementation(async (method) => {
      if (method === "GetAllCascadeTrajectories") {
        return { trajectorySummaries };
      }
      return { steps: [] };
    });

    mockScanDiskConversations.mockResolvedValue([
      { id: "c-new-disk", mtime: "2026-06-02T00:00:00.000Z" },
    ]);

    const res = await app().request("/api/conversations");
    const body = await res.json();

    expect(res.status).toBe(200);
    const keys = Object.keys(body.trajectorySummaries);
    expect(keys).toHaveLength(100);

    expect(keys).toContain("c-new-disk");
    expect(
      keys.filter((key) => key.startsWith("c-") && key !== "c-new-disk"),
    ).toHaveLength(99);
    expect(body.trajectorySummaries["c-new-disk"]).toMatchObject({
      _diskOnly: true,
      lastModifiedTime: "2026-06-02T00:00:00.000Z",
    });
  });

  it("uses conversation ID as a stable tie-breaker", async () => {
    const hubLS = makeInstance({ pid: 1, workspaceId: undefined });
    mockGetInstances.mockResolvedValue([hubLS]);

    const trajectorySummaries: Record<string, Record<string, unknown>> = {};
    for (let i = 101; i >= 1; i--) {
      const id = `c-${i.toString().padStart(3, "0")}`;
      trajectorySummaries[id] = {
        summary: `Conv ${i}`,
        stepCount: 5,
        lastModifiedTime: "2026-06-01T00:00:00.000Z",
        workspaces: [{ workspaceFolderAbsoluteUri: "file:///home/user/project" }],
      };
    }

    mockRpcCall.mockResolvedValue({ trajectorySummaries });

    const res = await app().request("/api/conversations");
    const body = await res.json();
    const keys = Object.keys(body.trajectorySummaries);

    expect(keys).toHaveLength(100);
    expect(keys[0]).toBe("c-001");
    expect(keys.at(-1)).toBe("c-100");
    expect(keys).not.toContain("c-101");
  });
});

describe("POST /api/conversations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    conversationAffinity.clear();
    conversationInstanceAffinity.clear();
    mockScanDiskConversations.mockResolvedValue([]);
  });

  it.each([
    { workspaceId: undefined },
    { workspaceId: "file_home_user_other", isHub: true },
  ])("sets the Antigravity 2.x required trajectory source and caches hub ownership: %o", async (scope) => {
    const hubLS = makeInstance({ pid: 4, ...scope });
    mockGetInstances.mockResolvedValue([hubLS]);
    mockRpcCall.mockResolvedValue({ cascadeId: "new-cascade" });

    const res = await app().request("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceFolderAbsoluteUri: "file:///home/user/project",
        fileAccessGranted: true,
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.cascadeId).toBe("new-cascade");
    expect(mockRpcCall).toHaveBeenCalledWith(
      "StartCascade",
      expect.objectContaining({
        source: "CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT",
        workspaceFolderAbsoluteUri: "file:///home/user/project",
        workspaceUris: ["file:///home/user/project"],
      }),
      hubLS,
    );
    expect(conversationAffinity.get("new-cascade")).toBe(
      "file_home_user_project",
    );
    expect(conversationInstanceAffinity.get("new-cascade")).toBe(hubLS);
  });

  it("accepts latest Antigravity workspaceUris requests", async () => {
    const hubLS = makeInstance({ pid: 5, workspaceId: undefined });
    mockGetInstances.mockResolvedValue([hubLS]);
    mockRpcCall.mockResolvedValue({ cascadeId: "new-cascade" });

    const res = await app().request("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceUris: ["file:///home/user/project"],
      }),
    });

    expect(res.status).toBe(201);
    expect(mockRpcCall).toHaveBeenCalledWith(
      "StartCascade",
      expect.objectContaining({
        workspaceFolderAbsoluteUri: "file:///home/user/project",
        workspaceUris: ["file:///home/user/project"],
      }),
      hubLS,
    );
    expect(conversationAffinity.get("new-cascade")).toBe(
      "file_home_user_project",
    );
  });

  it("infers a single known workspace when creating without workspace metadata", async () => {
    const hubLS = makeInstance({ pid: 6, workspaceId: undefined });
    mockGetInstances.mockResolvedValue([hubLS]);
    mockRpcCall.mockImplementation(async (method) => {
      if (method === "GetWorkspaceInfos") return { workspaceInfos: [] };
      if (method === "GetAllCascadeTrajectories") {
        return {
          trajectorySummaries: {
            existing: {
              trajectoryMetadata: {
                workspaces: [
                  { workspaceFolderAbsoluteUri: "file:///home/user/project" },
                ],
              },
            },
          },
        };
      }
      return { cascadeId: "new-cascade" };
    });

    const res = await app().request("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileAccessGranted: true }),
    });

    expect(res.status).toBe(201);
    expect(mockRpcCall).toHaveBeenCalledWith(
      "StartCascade",
      expect.objectContaining({
        workspaceFolderAbsoluteUri: "file:///home/user/project",
        workspaceUris: ["file:///home/user/project"],
      }),
      hubLS,
    );
  });
});

describe("POST /api/conversations: which Language Server starts it", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    conversationAffinity.clear();
    conversationInstanceAffinity.clear();
    mockRpcCall.mockResolvedValue({ cascadeId: "new-cascade" });
  });

  const uri = "file:///work/porta";

  it("uses the one that has the project open", async () => {
    const other = makeInstance({ workspaceId: "file_work_other" });
    const owner = makeInstance({ workspaceId: "file_work_porta" });
    const hub = makeInstance();
    mockGetInstances.mockResolvedValue([other, hub, owner]);

    const activated = await activatedDuring(async () => {
      const res = await post("/api/conversations", {
        workspaceFolderAbsoluteUri: uri,
        source: "CUSTOM_SOURCE",
        extra: 1,
      });
      expect(res.status).toBe(201);
    });

    expect(mockRpcCall.mock.calls).toEqual([
      [
        "StartCascade",
        {
          extra: 1,
          metadata: expect.not.objectContaining({ allowFileAccess: true }),
          source: "CUSTOM_SOURCE",
          workspaceFolderAbsoluteUri: uri,
          workspaceUris: [uri],
        },
        owner,
      ],
    ]);
    expect(activated).toEqual(["new-cascade"]);
    expect(conversationAffinity.get("new-cascade")).toBe("file_work_porta");
    expect(conversationInstanceAffinity.has("new-cascade")).toBe(false);
  });

  it("passes on every folder of the project, and the file access that was granted", async () => {
    const workspaceUris = [uri, "file:///work/docs"];
    mockGetInstances.mockResolvedValue([makeInstance()]);
    await post("/api/conversations", { workspaceUris, fileAccessGranted: true });

    expect(mockRpcCall.mock.lastCall?.[1]).toMatchObject({
      metadata: { allowFileAccess: true },
      workspaceFolderAbsoluteUri: uri,
      workspaceUris,
    });
  });

  const infos = (...uris: string[]) => ({
    workspaceInfos: uris.map((workspaceUri) => ({ workspaceUri })),
  });
  const summaries = (...uris: string[]) => ({
    trajectorySummaries: Object.fromEntries(
      uris.map((workspaceFolderAbsoluteUri, index) => [
        `c-${index}`,
        { workspaces: [{ workspaceFolderAbsoluteUri }] },
      ]),
    ),
  });

  it.each<[string, unknown, unknown, string?]>([
    ["the only open project", infos(uri, ""), {}, uri],
    [
      "the only project of earlier conversations",
      new RPCError("no", "unimplemented"),
      summaries(uri, uri),
      uri,
    ],
    ["no project when there are two", infos(uri), summaries("file:///work/other")],
    ["no project when none is known", {}, {}],
  ])("takes %s when the request names none", async (_name, open, earlier, expected) => {
    const instance = makeInstance({ workspaceId: "file_work_own" });
    mockGetInstances.mockResolvedValue([instance]);
    mockRpcCall.mockImplementation(async (method) => {
      if (method === "StartCascade") return { cascadeId: "new-cascade" };
      const answer = method === "GetWorkspaceInfos" ? open : earlier;
      if (answer instanceof Error) throw answer;
      return answer;
    });

    // The request has no body at all.
    const res = await app().request("/api/conversations", { method: "POST" });
    expect(res.status).toBe(201);
    expect(mockRpcCall.mock.lastCall).toEqual([
      "StartCascade",
      {
        metadata: expect.anything(),
        source: "CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT",
        workspaceFolderAbsoluteUri: expected,
        workspaceUris: expected && [expected],
      },
      instance,
    ]);
    expect(conversationAffinity.get("new-cascade")).toBe(
      expected ? "file_work_porta" : "file_work_own",
    );
  });

  it.each(["null", '{"workspaceFolderAbsoluteUri":5}'])(
    "takes the body %s for one that names no project",
    async (body) => {
      mockGetInstances.mockResolvedValue([makeInstance()]);

      const res = await app().request("/api/conversations", { method: "POST", body });
      expect(res.status).toBe(201);
    },
  );

  it("starts nothing while no Language Server runs", async () => {
    mockGetInstances.mockResolvedValue([]);

    const res = await post("/api/conversations", {});
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "No running Language Server found." });
    await expect(startConversation({ fileAccessGranted: false })).rejects.toMatchObject({
      code: "agent_unavailable",
    });
  });

  it.each([
    ["nobody has the project open", [makeInstance({ workspaceId: "file_work_other" })]],
    ["it is unclear who has it open", [makeInstance(), makeInstance()]],
  ])("starts nothing when %s", async (_name, instances) => {
    mockGetInstances.mockResolvedValue(instances);

    const res = await post("/api/conversations", { workspaceUris: ["", uri] });

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error:
        "No Language Server found for this workspace. Open the project in Antigravity first.",
      detail: uri,
    });
    await expect(
      startConversation({ workspaceUri: uri, fileAccessGranted: false }),
    ).rejects.toMatchObject({ code: "agent_unavailable" });
    expect(mockRpcCall).not.toHaveBeenCalled();
  });

  it("starts it in the hub while the IDE shows only its start screen", async () => {
    const hub = makeInstance({ pid: 2, isHub: true, workspaceId: "file_work_other" });
    mockGetInstances.mockResolvedValue([makeInstance(), hub]);

    const res = await post("/api/conversations", { workspaceFolderAbsoluteUri: uri });

    expect(res.status).toBe(201);
    expect(mockRpcCall).toHaveBeenCalledExactlyOnceWith(
      "StartCascade",
      expect.objectContaining({ workspaceFolderAbsoluteUri: uri }),
      hub,
    );
  });

  it("reports a Language Server that fails to start it", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    mockGetInstances.mockResolvedValue([makeInstance()]);
    mockRpcCall.mockRejectedValue(new RPCError("no", "internal"));

    const activated = await activatedDuring(async () => {
      const res = await post("/api/conversations", { workspaceFolderAbsoluteUri: uri });
      expect(res.status).toBe(502);
    });
    expect(activated).toEqual([]);
  });
});

describe("GET /api/conversations/:id/steps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    conversationAffinity.clear();
    conversationInstanceAffinity.clear();
    mockScanDiskConversations.mockResolvedValue([]);
  });

  it("caps limit to MAX_STEPS_LIMIT", async () => {
    mockRpcForConversation.mockImplementation(async (method, _id, body) => {
      if (method === "GetCascadeTrajectorySteps") {
        return {
          steps: Array.from({ length: 200 }, (_, i) => ({
            id: body.stepOffset + i,
          })),
        };
      }
      return {};
    });

    const res = await app().request("/api/conversations/c-1/steps?limit=999");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.steps).toHaveLength(500);
    expect(mockRpcForConversation).toHaveBeenCalledTimes(3);
  });

  it("caps oversized tail to MAX_STEPS_LIMIT", async () => {
    const hubLS = makeInstance({ pid: 10 });
    mockRpcForConversation.mockImplementation(async (method, _id, body) => {
      if (method === "GetCascadeTrajectorySteps") {
        return {
          steps: Array.from({ length: 200 }, (_, i) => ({
            id: body.stepOffset + i,
          })),
        };
      }
      return {};
    });
    mockGetStepCount.mockResolvedValue({ count: 2000, instance: hubLS });

    const res = await app().request("/api/conversations/c-1/steps?tail=99999");
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.offset).toBe(1500);
    expect(body.steps).toHaveLength(500);

    expect(mockRpcForConversation).toHaveBeenCalledWith(
      "GetCascadeTrajectorySteps",
      "c-1",
      expect.objectContaining({ stepOffset: 1500 }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("handles invalid tail gracefully", async () => {
    const hubLS = makeInstance({ pid: 10 });
    mockRpcForConversation.mockImplementation(async (method) => {
      if (method === "GetCascadeTrajectorySteps") {
        return { steps: [] };
      }
      return {};
    });
    mockGetStepCount.mockResolvedValue({ count: 2000, instance: hubLS });

    const res = await app().request("/api/conversations/c-1/steps?tail=-50");
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.offset).toBe(1900);
    expect(body.steps).toHaveLength(0);

    expect(mockRpcForConversation).toHaveBeenCalledWith(
      "GetCascadeTrajectorySteps",
      "c-1",
      expect.objectContaining({ stepOffset: 1900 }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("caps oversized-step placeholders before allocating them", async () => {
    mockRpcForConversation.mockRejectedValue(
      new RPCError("step at offset 999999 larger than 4194304 byte limit", "internal"),
    );

    const res = await app().request("/api/conversations/c-1/steps?limit=20");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.steps).toHaveLength(20);
  });

  it("caps invalid UTF-8 placeholders before allocating them", async () => {
    const hubLS = makeInstance({ pid: 10 });
    mockGetStepCount.mockResolvedValue({ count: 999999, instance: hubLS });
    mockRpcForConversation.mockRejectedValue(
      new RPCError("invalid UTF-8 in step data", "internal"),
    );

    const res = await app().request("/api/conversations/c-1/steps?limit=20");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.steps).toHaveLength(20);
  });
});

describe("GET /api/conversations/:id", () => {
  it("returns what the Language Server knows", async () => {
    vi.clearAllMocks();
    mockRpcForConversation.mockResolvedValue({ status: "CASCADE_RUN_STATUS_IDLE" });

    const res = await app().request("/api/conversations/c-1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "CASCADE_RUN_STATUS_IDLE" });
    expect(mockRpcForConversation.mock.calls).toEqual([
      ["GetCascadeTrajectory", "c-1", { cascadeId: "c-1" }, undefined, true],
    ]);
  });
});

describe("GET /api/conversations/:id/items", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    messageTracker.clearConversation("c-1");
  });

  async function getItems(query = ""): Promise<TranscriptPage> {
    const res = await app().request(`/api/conversations/c-1/items${query}`);
    expect(res.status).toBe(200);
    return res.json();
  }

  it("returns a page of items", async () => {
    serveSteps([
      userInput("Go"),
      { type: "CORTEX_STEP_TYPE_RUN_COMMAND", runCommand: { commandLine: "ls" } },
      { type: "NEW" },
    ]);
    messageTracker.trackPendingMessage("c-1", "opt-1", 0);

    expect(await getItems()).toEqual({
      contractVersion: 1,
      offset: 0,
      items: [
        { kind: "user_message", text: "Go", clientMessageId: "opt-1" },
        { kind: "command", command: "ls" },
        { kind: "hidden" },
      ],
    });
  });

  it.each([
    ["", 0, 100, undefined],
    ["?offset=30", 30, 100, undefined],
    ["?offset=30&limit=5", 30, 5, undefined],
    ["?limit=1", 0, 1, undefined],
    ["?limit=0", 0, 100, undefined],
    ["?limit=-1", 0, 100, undefined],
    ["?tail=1", 149, 1, 150],
    ["?tail=7", 143, 7, 150],
    ["?tail=7&limit=3", 143, 3, 150],
    ["?tail=no", 50, 100, 150],
    ["?offset=no", 0, 100, undefined],
    ["?offset=-5", 0, 100, undefined],
  ])("takes the same parameters as /steps: %s", async (query, offset, count, total) => {
    serveSteps(Array.from({ length: 150 }, (_, index) => userInput(`${index}`)));

    const page = await getItems(query);
    expect(page.offset).toBe(offset);
    expect(page.total).toBe(total);
    expect(page.items.map((item) => item.kind === "user_message" && item.text)).toEqual(
      Array.from({ length: count }, (_, index) => `${offset + index}`),
    );

    const steps = await app().request(`/api/conversations/c-1/steps${query}`);
    const { stepCount, ...rest } = await steps.json();
    expect(rest.offset).toBe(offset);
    expect(rest.steps).toHaveLength(count);
    expect(stepCount).toBe(total);
  });

  /** What the human wrote, or in brackets what stands in for a step. */
  const wordsOf = (item: TranscriptItem) =>
    item.kind === "tool" ? `(${item.summary})` : item.kind === "user_message" && item.text;

  it("keeps the place of steps that cannot be read", async () => {
    const steps = Array.from({ length: 8 }, (_, index) => userInput(`${index}`));
    const tooLarge = (offset: number) =>
      new RPCError(`step at offset ${offset} larger than 4194304 byte limit`, "internal");
    const invalid = new RPCError("invalid UTF-8", "internal");
    const errors = [tooLarge(0), undefined, tooLarge(3), tooLarge(3), invalid, invalid];
    mockGetStepCount.mockResolvedValue({ count: steps.length });
    mockRpcForConversation.mockImplementation(async (_method, _id, { stepOffset }) => {
      if (errors[stepOffset]) throw errors[stepOffset];
      // A response ends before the next step that is too large.
      return { steps: stepOffset === 1 ? [steps[1]] : steps.slice(stepOffset) };
    });
    const log = vi.spyOn(console, "log").mockImplementationOnce(() => {});

    const { items } = await getItems();
    expect(items.map(wordsOf)).toEqual([
      "(Language Server: step exceeds 4MB protobuf limit)",
      "1",
      "(Language Server: step exceeds 4MB protobuf limit)",
      "(Language Server: step exceeds 4MB protobuf limit)",
      "(Language Server: invalid UTF-8 in step data)",
      "(Language Server: invalid UTF-8 in step data)",
      "6",
      "7",
    ]);
    expect(log).toHaveBeenLastCalledWith("Skipping corrupted range [4, 5] (2 steps)");
    // It does not ask for a step that is known to be too large.
    const asked = mockRpcForConversation.mock.calls.map(([, , body]) => body.stepOffset);
    expect(asked).not.toContain(3);
  });

  it("asks for the length once, however many steps cannot be read", async () => {
    const instance = makeInstance();
    mockGetStepCount.mockResolvedValue({ count: 6, instance });
    mockRpcForConversation.mockImplementation(async (_method, _id, { stepOffset }) => {
      if (stepOffset === 1 || stepOffset === 5) {
        throw new RPCError("invalid UTF-8", "internal");
      }
      return { steps: stepOffset < 6 ? [userInput(`${stepOffset}`)] : [] };
    });
    vi.spyOn(console, "log")
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {});

    const { items } = await getItems();
    expect(items.map(wordsOf)).toEqual([
      "0",
      "(Language Server: invalid UTF-8 in step data)",
      "2",
      "3",
      "4",
      "(Language Server: invalid UTF-8 in step data)",
    ]);
    expect(mockGetStepCount.mock.calls).toEqual([["c-1", undefined, true]]);
    // From then on, the reads go to the Language Server that gave the length.
    expect(mockRpcForConversation.mock.lastCall?.[3]).toBe(instance);
  });

  it("starts at the first step when nobody knows the length", async () => {
    serveSteps(["1", "2", "3"].map(userInput));
    mockGetStepCount.mockResolvedValue({ count: 0 });

    const page = await getItems("?tail=1");
    expect(page.offset).toBe(0);
    expect(page.items).toHaveLength(3);
  });

  it("returns an empty page when there are no steps", async () => {
    mockRpcForConversation.mockResolvedValue({});

    expect(await getItems("?offset=3")).toMatchObject({ offset: 3, items: [] });
  });

  it("explains a subagent whose call is just before the page", async () => {
    serveSteps([
      userInput("Go"),
      {
        type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
        plannerResponse: {
          toolCalls: [{ name: "invoke_subagent", argumentsJson: '{"Role":"Reviewer"}' }],
        },
      },
      { type: "CORTEX_STEP_TYPE_INVOKE_SUBAGENT" },
    ]);

    expect(await getItems("?offset=2")).toMatchObject({
      offset: 2,
      items: [{ kind: "subagent", agents: [{ role: "Reviewer" }] }],
    });
  });

  it("lets any Language Server answer", async () => {
    serveSteps([userInput("Go")]);
    await getItems("?tail=1");

    expect(mockGetStepCount.mock.calls).toEqual([["c-1", undefined, true]]);
    expect(mockRpcForConversation.mock.calls).toEqual([
      ["GetCascadeTrajectorySteps", "c-1", { cascadeId: "c-1", stepOffset: 0 }, undefined, true],
    ]);
  });

  // The web app takes a 404 for a server that is too old to have this endpoint.
  it.each([
    ["unavailable", 503],
    ["not_found", 502],
  ])("answers the error %s with %i", async (code, status) => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    mockRpcForConversation.mockRejectedValue(new RPCError("no", code));

    const res = await app().request("/api/conversations/c-1/items");
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ code });
  });
});

describe("POST /api/conversations/:id/messages", () => {
  const instance = makeInstance();

  beforeEach(() => {
    vi.clearAllMocks();
    messageTracker.clearConversation("c-1");
    mockGetStepCount.mockResolvedValue({ count: 4, instance });
    mockRpcForConversation.mockResolvedValue({ ok: true });
  });

  const items = [{ text: "Go" }];
  const sentMessages = () =>
    mockRpcForConversation.mock.calls.filter(
      ([method]) => method === "SendUserCascadeMessage",
    );

  it("sends the text to the Language Server that has the conversation", async () => {
    const res = await post("/api/conversations/c-1/messages", { items });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockGetStepCount.mock.calls).toEqual([["c-1"]]);
    expect(sentMessages()).toEqual([
      [
        "SendUserCascadeMessage",
        "c-1",
        {
          metadata: expect.not.objectContaining({ allowFileAccess: true }),
          cascadeId: "c-1",
          items,
        },
        instance,
      ],
    ]);
  });

  it("passes on everything else that a message can have", async () => {
    const media = [{ mimeType: "image/png", inlineData: "abc123" }];
    await post("/api/conversations/c-1/messages", {
      items,
      media,
      model: "MODEL_1",
      plannerType: "planning",
      fileAccessGranted: true,
    });

    expect(mockRpcForConversation.mock.calls).toEqual([
      [
        "SendUserCascadeMessage",
        "c-1",
        {
          metadata: expect.objectContaining({ allowFileAccess: true }),
          cascadeId: "c-1",
          items,
          media,
          cascadeConfig: {
            plannerConfig: {
              plannerTypeConfig: { planning: {} },
              requestedModel: { model: "MODEL_1" },
            },
          },
        },
        instance,
      ],
    ]);
  });

  it.each([
    [{ media: [] }, undefined],
    [{ media: "abc123" }, undefined],
    [{ plannerType: "fast" }, { plannerTypeConfig: { conversational: {} } }],
    [
      { model: "MODEL_1" },
      {
        plannerTypeConfig: { conversational: {} },
        requestedModel: { model: "MODEL_1" },
      },
    ],
  ])("builds the planner settings for %j", async (options, plannerConfig) => {
    await post("/api/conversations/c-1/messages", { items, ...options });

    const [[, , request]] = sentMessages();
    expect(request.cascadeConfig?.plannerConfig).toEqual(plannerConfig);
    expect(request).not.toHaveProperty("media");
  });

  it("takes the model that Antigravity starts with, if the client names none", async () => {
    mockRpcForConversation.mockImplementation(async (method) =>
      method === "GetCascadeModelConfigData"
        ? { defaultOverrideModelConfig: { modelOrAlias: { model: "MODEL_9" } } }
        : {},
    );
    await post("/api/conversations/c-1/messages", { items });
    await post("/api/conversations/c-1/messages", { items, model: "MODEL_1" });

    expect(
      sentMessages().map(
        ([, , { cascadeConfig }]) => cascadeConfig.plannerConfig.requestedModel,
      ),
    ).toEqual([{ model: "MODEL_9" }, { model: "MODEL_1" }]);
  });

  it("sends the message even if nobody knows the models", async () => {
    mockRpcForConversation.mockRejectedValueOnce(new RPCError("no", "unavailable"));
    const res = await post("/api/conversations/c-1/messages", { items });

    expect(res.status).toBe(200);
    expect(sentMessages()).toHaveLength(1);
  });

  it("wakes the streams before it sends", async () => {
    const events: string[] = [];
    conversationSignals.once("activate", (id) => events.push(`activate ${id}`));
    mockRpcForConversation.mockImplementation(async (method) => {
      events.push(method);
      return {};
    });
    await post("/api/conversations/c-1/messages", { items, model: "MODEL_1" });

    expect(events).toEqual(["activate c-1", "SendUserCascadeMessage"]);
  });

  it.each([
    ["marks the new message with the ID of the client, but no earlier one", "opt-1", true, "opt-1"],
    ["ignores an ID that is not text", 5, true, undefined],
    ["does not wait for a message that was not sent", "opt-1", false, undefined],
  ])("%s", async (_name, clientMessageId, isSent, shown) => {
    if (!isSent) {
      vi.spyOn(console, "error").mockImplementationOnce(() => {});
      mockRpcForConversation.mockRejectedValue(new RPCError("no", "unavailable"));
    }
    await post("/api/conversations/c-1/messages", { items, clientMessageId });
    serveSteps(["1", "2", "3", "4", "Go"].map(userInput));

    const res = await app().request("/api/conversations/c-1/items");
    const page: TranscriptPage = await res.json();
    expect(
      page.items.map((item) => item.kind === "user_message" && item.clientMessageId),
    ).toEqual([undefined, undefined, undefined, undefined, shown]);
  });

  it("does not pass on the ID of a message that nobody has looked at", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await post("/api/conversations/c-1/messages", { items, clientMessageId: "opt-1" });
    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    mockGetStepCount.mockResolvedValue({ count: 135, instance });
    await post("/api/conversations/c-1/messages", { items, clientMessageId: "opt-2" });
    vi.useRealTimers();

    const [step] = messageTracker.annotateSteps("c-1", 135, [userInput("Go")]);
    expect(step).toMatchObject({ clientMessageId: "opt-2" });
  });

  it.each([
    ["while the first one is on its way", false],
    ["after the conversation shows it", true],
  ])("takes the same message only once, %s", async (_name, isShown) => {
    const message = { items, clientMessageId: "opt-1" };
    const first = post("/api/conversations/c-1/messages", message);
    if (isShown) {
      await first;
      serveSteps(["1", "2", "3", "4", "Go"].map(userInput));
      await app().request("/api/conversations/c-1/items");
    }
    const second = post("/api/conversations/c-1/messages", message);

    expect([(await first).status, (await second).status]).toEqual([200, 200]);
    expect(sentMessages()).toHaveLength(1);

    await post("/api/conversations/c-1/messages", { ...message, clientMessageId: "opt-2" });
    expect(sentMessages()).toHaveLength(2);
  });

  it("takes a message again that did not go out", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    mockRpcForConversation.mockRejectedValueOnce(new RPCError("no", "unavailable"));
    const message = { items, model: "MODEL_1", clientMessageId: "opt-1" };
    const answers = [
      await post("/api/conversations/c-1/messages", message),
      await post("/api/conversations/c-1/messages", message),
    ];

    expect(answers.map((answer) => answer.ok)).toEqual([false, true]);
    expect(mockRpcForConversation).toHaveBeenCalledTimes(2);
  });

  it("sends one message after the other", async () => {
    const sent: string[] = [];
    let finishFirst = () => {};
    const first = new Promise<void>((resolve) => (finishFirst = resolve));
    mockRpcForConversation.mockImplementation(async (_method, _id, body) => {
      sent.push(body.items[0].text);
      if (sent.length === 1) await first;
      return {};
    });

    const requests = ["one", "two"].map((text) =>
      post("/api/conversations/c-1/messages", { items: [{ text }], model: "MODEL_1" }),
    );
    await vi.waitFor(() => expect(sent).toEqual(["one"]));
    finishFirst();
    await Promise.all(requests);
    expect(sent).toEqual(["one", "two"]);
  });
});

describe("other changes to a conversation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRpcForConversation.mockResolvedValue({ ok: true });
  });

  const metadata = expect.objectContaining({ allowFileAccess: true });

  it.each([
    ["POST", "/stop", "CancelCascadeInvocation", { cascadeId: "c-1" }],
    ["DELETE", "", "DeleteCascadeTrajectory", { cascadeId: "c-1", metadata }],
    [
      "POST",
      "/revert",
      "RevertToCascadeStep",
      { cascadeId: "c-1", stepIndex: 3, metadata },
    ],
  ])("%s %s goes to the owner only", async (method, path, rpcMethod, body) => {
    const res = await app().request(`/api/conversations/c-1${path}`, {
      method,
      body: method === "POST" ? JSON.stringify({ stepIndex: 3 }) : undefined,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    expect(mockRpcForConversation.mock.calls).toEqual([[rpcMethod, "c-1", body]]);
  });

  it.each([
    ["POST", "/revert", ["c-1"]],
    ["DELETE", "", []],
  ])("%s %s forgets the messages it waits for", async (method, path, activated) => {
    messageTracker.trackPendingMessage("c-1", "opt-1", 0);

    // Only after a revert is there something new for the streams.
    expect(
      await activatedDuring(() =>
        app().request(`/api/conversations/c-1${path}`, {
          method,
          body: method === "POST" ? JSON.stringify({ stepIndex: 3 }) : undefined,
        }),
      ),
    ).toEqual(activated);
    expect(messageTracker.annotateSteps("c-1", 0, [userInput("Go")])).toEqual([
      userInput("Go"),
    ]);
  });
});

describe("following a chat for whoever is not looking at it", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetStepCount.mockResolvedValue({ count: 4, instance: undefined });
    mockRpcForConversation.mockResolvedValue({ ok: true });
  });

  const answer = { trajectoryId: "traj-1", stepIndex: 12, absolutePathUri: "" };
  const request = (method: string, path: string, body: object) =>
    app().request(`/api/conversations/c-1${path}`, {
      method,
      body: method === "POST" ? JSON.stringify(body) : undefined,
    });

  const BEGINS: [string, string, object][] = [
    ["POST", "/messages", { items: [{ text: "Go" }] }],
    ["POST", "/file-permission", answer],
    ["POST", "/command-action", answer],
    ["POST", "/ask-question", answer],
  ];
  const ENDS: [string, string, object][] = [
    ["POST", "/stop", {}],
    ["POST", "/revert", { stepIndex: 3 }],
    ["DELETE", "", {}],
  ];

  it.each(BEGINS)("begins with %s %s", async (method, path, body) => {
    await request(method, path, body);
    expect(follower.follow.mock.calls).toEqual([["c-1"]]);
    expect(follower.forget).not.toHaveBeenCalled();
  });

  it.each(ENDS)("ends with %s %s", async (method, path, body) => {
    await request(method, path, body);
    expect(follower.forget.mock.calls).toEqual([["c-1"]]);
    expect(follower.follow).not.toHaveBeenCalled();
  });

  it.each([...BEGINS, ...ENDS])(
    "is not affected by %s %s when Antigravity refuses it",
    async (method, path, body) => {
      vi.spyOn(console, "error").mockImplementationOnce(() => {});
      mockRpcForConversation.mockRejectedValue(new RPCError("no", "internal"));
      await request(method, path, body);
      expect(follower.follow).not.toHaveBeenCalled();
      expect(follower.forget).not.toHaveBeenCalled();
    },
  );
});

describe("a Language Server that does not answer", () => {
  it.each([
    ["GET", ""],
    ["GET", "/steps"],
    ["DELETE", ""],
    ["POST", "/messages"],
    ["POST", "/stop"],
    ["POST", "/revert"],
    ["POST", "/file-permission"],
    ["POST", "/command-action"],
    ["POST", "/ask-question"],
  ])("is reported by %s /api/conversations/:id%s", async (method, path) => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    mockGetStepCount.mockResolvedValue({ count: 0 });
    mockRpcForConversation.mockRejectedValue(new RPCError("no", "unavailable"));

    const body = { trajectoryId: "traj-1", stepIndex: 1, absolutePathUri: "" };
    const res = await app().request(`/api/conversations/c-1${path}`, {
      method,
      body: method === "POST" ? JSON.stringify(body) : undefined,
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "Language Server unavailable",
      code: "unavailable",
    });
  });
});

describe("the older endpoints for answers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRpcForConversation.mockResolvedValue({ ok: true });
  });

  const trajectoryId = "traj-1";
  const stepIndex = 12;

  it.each([
    ["file-permission", { stepIndex, absolutePathUri: "" }],
    ["file-permission", { trajectoryId, absolutePathUri: "" }],
    ["file-permission", { trajectoryId, stepIndex }],
    ["command-action", { stepIndex }],
    ["command-action", { trajectoryId }],
    ["ask-question", { stepIndex }],
    ["ask-question", { trajectoryId }],
  ])("%s refuses the incomplete request %j", async (path, body) => {
    const res = await post(`/api/conversations/c-1/${path}`, body);

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(
      /^Missing required fields: trajectoryId, stepIndex/,
    );
    expect(mockRpcForConversation).not.toHaveBeenCalled();
  });

  it.each([
    [
      "file-permission",
      { scope: "all", absolutePathUri: "" },
      { filePermission: { allow: false, scope: 0, absolutePathUri: "" } },
    ],
    ["command-action", {}, { permission: { allow: false } }],
    [
      "ask-question",
      { responses: "none", cancelled: true },
      { askQuestion: { responses: [], cancelled: true } },
    ],
  ])("%s fills in what %j leaves open", async (path, body, answer) => {
    await post(`/api/conversations/c-1/${path}`, { trajectoryId, stepIndex: "12", ...body });

    expect(mockRpcForConversation.mock.calls).toEqual([
      [
        "HandleCascadeUserInteraction",
        "c-1",
        { cascadeId: "c-1", interaction: { trajectoryId, stepIndex, ...answer } },
      ],
    ]);
  });
});

describe("POST /api/conversations/:id/approvals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Without a trajectory, nobody could answer this one.
    serveStep({ status: WAITING });
  });

  const WAITING = "CORTEX_STEP_STATUS_WAITING";
  /** Its place in the chat, which is not always its number in Antigravity. */
  const position = 3;
  const target = { trajectoryId: "traj-1", stepIndex: 12 };

  function serveStep(step: Record<string, unknown>) {
    mockRpcForConversation.mockImplementation(async (method) =>
      method === "GetCascadeTrajectorySteps" ? { steps: [step] } : { ok: true },
    );
  }

  const waiting = (step: Record<string, unknown>) => ({
    status: WAITING,
    metadata: { sourceTrajectoryStepInfo: target },
    ...step,
  });
  const answers = () =>
    mockRpcForConversation.mock.calls.filter(
      ([method]) => method === "HandleCascadeUserInteraction",
    );
  const path = "file:///work/porta/src/a.ts";
  const permission = (action: string) => ({
    requestedInteraction: { permission: { resource: { action, target: path } } },
  });
  const fileAccess = {
    viewFile: { filePermissionRequest: { absolutePathUri: path } },
  };
  const command = {
    type: "CORTEX_STEP_TYPE_RUN_COMMAND",
    runCommand: { proposedCommandLine: "npm install" },
  };
  const store = {
    question: "Which store?",
    options: [{ id: "a", text: "SQLite" }, { text: "Other" }],
  };
  const languages = {
    question: "Which languages?",
    options: [
      { id: "de", text: "German" },
      { id: "fr", text: "French" },
    ],
    isMultiSelect: true,
  };
  const questions = {
    type: "CORTEX_STEP_TYPE_ASK_QUESTION",
    askQuestion: { questions: [store, languages] },
  };

  /** The ID that a client gets for the request of this step. */
  function approvalId(step: Record<string, unknown>): string {
    const [item] = stepsToItems([waiting(step)], { offset: position });
    if (item.kind === "approval") return item.request.id;
    if (item.kind === "command" && item.approval) return item.approval.id;
    throw new Error(`Expected a request, got ${item.kind}`);
  }

  // Each body is what the web app sent to the older endpoint for this choice.
  it.each<[string, Record<string, unknown>, ApprovalResponse, string, unknown]>([
    [
      "Deny file access",
      fileAccess,
      { optionId: "deny" },
      "file-permission",
      { allow: false, scope: 0, absolutePathUri: path },
    ],
    [
      "Allow file access once",
      fileAccess,
      { optionId: "allow" },
      "file-permission",
      { allow: true, scope: 1, absolutePathUri: path },
    ],
    [
      "Allow file access for the conversation",
      fileAccess,
      { optionId: "allow-longer" },
      "file-permission",
      { allow: true, scope: 2, absolutePathUri: path },
    ],
    [
      "Allow file access without a scope",
      permission("write_file"),
      { optionId: "allow" },
      "command-action",
      { approved: true },
    ],
    [
      "Deny file access without a scope",
      permission("read_file"),
      { optionId: "deny" },
      "command-action",
      { approved: false },
    ],
    [
      "Allow web access",
      permission("read_url"),
      { optionId: "allow" },
      "command-action",
      { approved: true },
    ],
    [
      "Deny web access",
      permission("read_url"),
      { optionId: "deny" },
      "command-action",
      { approved: false },
    ],
    [
      "Approve a command",
      command,
      { optionId: "allow" },
      "command-action",
      { approved: true },
    ],
    [
      "Reject a command",
      command,
      { optionId: "deny" },
      "command-action",
      { approved: false },
    ],
    [
      "Submit answers",
      questions,
      {
        answers: [
          { questionId: "0", optionIds: ["Other"], text: " DuckDB " },
          { questionId: "1", optionIds: ["fr", "de"] },
        ],
      },
      "ask-question",
      {
        responses: [
          { ...store, selectedOptionIds: ["Other"], writeInResponse: "DuckDB" },
          { ...languages, selectedOptionIds: ["fr", "de"] },
        ],
        cancelled: false,
      },
    ],
    [
      "Skip a question",
      questions,
      { optionId: "skip" },
      "ask-question",
      {
        responses: [
          { ...store, selectedOptionIds: [], skipped: true },
          { ...languages, selectedOptionIds: [], skipped: true },
        ],
        cancelled: false,
      },
    ],
  ])("%s: sends what the older endpoint sends", async (_name, step, response, older, body) => {
    const id = approvalId(step);
    serveStep(waiting(step));
    const oldResponse = await post(`/api/conversations/c-1/${older}`, {
      ...target,
      ...(body as object),
    });
    const activated = await activatedDuring(async () => {
      const res = await post("/api/conversations/c-1/approvals", {
        approvalId: id,
        response,
      });
      expect(res.status).toBe(oldResponse.status);
      expect(await res.json()).toEqual(await oldResponse.json());
    });

    const [oldCall, newCall] = answers();
    expect(newCall).toEqual(oldCall);
    expect(activated).toEqual(["c-1"]);
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    [
      "another command is in its place",
      command,
      waiting({ ...command, runCommand: { proposedCommandLine: "rm -r ." } }),
    ],
    [
      "it asks for another file",
      fileAccess,
      waiting({ viewFile: { filePermissionRequest: { absolutePathUri: "file:///etc" } } }),
    ],
    [
      "it asks another question",
      questions,
      waiting({ ...questions, askQuestion: { questions: [languages, store] } }),
    ],
    ["it was answered elsewhere", command, { ...waiting(command), status: "CORTEX_STEP_STATUS_DONE" }],
    ["a message is in its place", command, userInput("Something else")],
    ["the step cannot be read", command, { type: "CORTEX_STEP_TYPE_USER_INPUT", _corrupted: true }],
  ])("passes no answer on when %s", async (_name, seen, now) => {
    serveStep(now);
    const activated = await activatedDuring(async () => {
      const res = await post("/api/conversations/c-1/approvals", {
        approvalId: approvalId(seen),
        response: { optionId: seen === questions ? "skip" : "deny" },
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("not open any more");
    });
    expect(answers()).toEqual([]);
    expect(activated).toEqual([]);
  });

  it("passes no answer on when the step is gone", async () => {
    mockRpcForConversation.mockResolvedValue({});
    const res = await post("/api/conversations/c-1/approvals", {
      approvalId: approvalId(command),
      response: { optionId: "allow" },
    });
    expect(res.status).toBe(400);
    expect(answers()).toEqual([]);
  });

  it.each([
    ["an answer on when a later step hides the request", "invalid UTF-8", 200, 1],
    ["no answer on when Antigravity cannot look", "connection refused", 502, 0],
  ])("passes %s", async (_name, reason, status, count) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockRpcForConversation.mockImplementation(async (method) => {
      if (method === "GetCascadeTrajectorySteps") throw new RPCError(reason, "internal");
      return {};
    });
    const res = await post("/api/conversations/c-1/approvals", {
      approvalId: approvalId(command),
      response: { optionId: "allow" },
    });
    expect(res.status).toBe(status);
    expect(answers()).toHaveLength(count);
  });

  it("looks where it answers, because other windows can have an old copy", async () => {
    serveStep(waiting(command));
    await post("/api/conversations/c-1/approvals", {
      approvalId: approvalId(command),
      response: { optionId: "allow" },
    });
    // Without more arguments, only the owner is asked.
    expect(mockRpcForConversation.mock.calls[0]).toEqual([
      "GetCascadeTrajectorySteps",
      "c-1",
      { cascadeId: "c-1", stepOffset: position },
    ]);
  });

  it("keeps following the chat, but not for this request", async () => {
    serveStep(waiting(command));
    await post("/api/conversations/c-1/approvals", {
      approvalId: approvalId(command),
      response: { optionId: "allow" },
    });
    expect(follower.follow.mock.calls).toEqual([["c-1", approvalId(command)]]);
  });

  it.each([
    ["no JSON", "{"],
    ["no object", "null"],
    ["no ID", JSON.stringify({ response: { optionId: "allow" } })],
    [
      "a broken ID",
      JSON.stringify({ approvalId: "nonsense", response: { optionId: "allow" } }),
    ],
    ["no response", JSON.stringify({ approvalId: approvalId(command) })],
    [
      "a response that does not fit",
      JSON.stringify({ approvalId: approvalId(command), response: { optionId: "skip" } }),
    ],
  ])("refuses a request with %s", async (_name, body) => {
    const activated = await activatedDuring(async () => {
      const res = await app().request("/api/conversations/c-1/approvals", {
        method: "POST",
        body,
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/Reload the page and answer it again\.$/);
    });

    expect(mockRpcForConversation).not.toHaveBeenCalled();
    expect(activated).toEqual([]);
  });

  it("reports an answer that the Language Server refuses", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    mockRpcForConversation.mockRejectedValue(new RPCError("no", "internal"));

    const activated = await activatedDuring(async () => {
      const res = await post("/api/conversations/c-1/approvals", {
        approvalId: approvalId(command),
        response: { optionId: "allow" },
      });
      expect(res.status).toBe(502);
    });
    expect(activated).toEqual([]);
    expect(follower.follow).not.toHaveBeenCalled();
  });
});

describe("POST /api/conversations/:id/ask-question", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    conversationAffinity.clear();
    conversationInstanceAffinity.clear();
    mockScanDiskConversations.mockResolvedValue([]);
    mockRpcForConversation.mockResolvedValue({ ok: true });
  });

  it("forwards ask-question responses as a CascadeUserInteraction", async () => {
    const responses = [
      {
        question: "Pick one",
        selectedOptionIds: ["b"],
      },
    ];

    const res = await app().request("/api/conversations/c-1/ask-question", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        trajectoryId: "traj-1",
        stepIndex: 9,
        responses,
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true });
    expect(mockRpcForConversation).toHaveBeenCalledWith(
      "HandleCascadeUserInteraction",
      "c-1",
      {
        cascadeId: "c-1",
        interaction: {
          trajectoryId: "traj-1",
          stepIndex: 9,
          askQuestion: {
            responses,
            cancelled: false,
          },
        },
      },
    );
  });

  it("rejects requests without trajectory coordinates", async () => {
    const res = await app().request("/api/conversations/c-1/ask-question", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ responses: [] }),
    });

    expect(res.status).toBe(400);
    expect(mockRpcForConversation).not.toHaveBeenCalled();
  });
});

describe("POST /api/conversations/:id/file-permission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    conversationAffinity.clear();
    conversationInstanceAffinity.clear();
    mockScanDiskConversations.mockResolvedValue([]);
    mockRpcForConversation.mockResolvedValue({ ok: true });
  });

  it("forwards file-permission decision as a CascadeUserInteraction", async () => {
    const res = await app().request("/api/conversations/c-1/file-permission", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        trajectoryId: "traj-1",
        stepIndex: 12,
        allow: true,
        scope: 1,
        absolutePathUri: "file:///some/path",
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true });
    expect(mockRpcForConversation).toHaveBeenCalledWith(
      "HandleCascadeUserInteraction",
      "c-1",
      {
        cascadeId: "c-1",
        interaction: {
          trajectoryId: "traj-1",
          stepIndex: 12,
          filePermission: {
            allow: true,
            scope: 1,
            absolutePathUri: "file:///some/path",
          },
        },
      },
    );
  });

  it("rejects invalid requests", async () => {
    const res = await app().request("/api/conversations/c-1/file-permission", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allow: true }),
    });

    expect(res.status).toBe(400);
    expect(mockRpcForConversation).not.toHaveBeenCalled();
  });
});

describe("POST /api/conversations/:id/command-action", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    conversationAffinity.clear();
    conversationInstanceAffinity.clear();
    mockScanDiskConversations.mockResolvedValue([]);
    mockRpcForConversation.mockResolvedValue({ ok: true });
  });

  it("forwards the decision as a generic permission response", async () => {
    const res = await app().request("/api/conversations/c-1/command-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        trajectoryId: "traj-1",
        stepIndex: 12,
        approved: true,
      }),
    });

    expect(res.status).toBe(200);
    expect(mockRpcForConversation).toHaveBeenCalledWith(
      "HandleCascadeUserInteraction",
      "c-1",
      {
        cascadeId: "c-1",
        interaction: {
          trajectoryId: "traj-1",
          stepIndex: 12,
          permission: {
            allow: true,
          },
        },
      },
    );
  });

  it.each([true, false])("passes on a web/tool permission (%s) and resumes polling", async (approved) => {
    const activate = vi.fn();
    conversationSignals.on("activate", activate);
    try {
      const res = await app().request("/api/conversations/c-1/command-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trajectoryId: "traj-web", stepIndex: 0, approved }),
      });
      expect(res.status).toBe(200);
      expect(mockRpcForConversation).toHaveBeenCalledWith(
        "HandleCascadeUserInteraction", "c-1", {
          cascadeId: "c-1",
          interaction: { trajectoryId: "traj-web", stepIndex: 0, permission: { allow: approved } },
        },
      );
      expect(activate).toHaveBeenCalledWith("c-1");
    } finally {
      conversationSignals.off("activate", activate);
    }
  });
});
