import { afterEach, describe, expect, it, vi } from "vitest";

async function loadClient(env: Record<string, string> = {}) {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) {
    vi.stubEnv(key, value);
  }
  return import("../api/client");
}

async function loadApi(env: Record<string, string> = {}) {
  return (await loadClient(env)).api;
}

describe("api client", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("parses JSON responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: "ok",
            proxy: { port: 3100, uptime: 1 },
            languageServers: [],
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      ),
    );

    const api = await loadApi();
    await expect(api.health()).resolves.toMatchObject({ status: "ok" });
  });

  it("throws a clear error when the API returns HTML", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("<!doctype html><html><body>Not JSON</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        }),
      ),
    );

    const api = await loadApi();
    await expect(api.health()).rejects.toThrow(
      "API returned non-JSON for /api/health: <!doctype html><html><body>Not JSON</body></html>",
    );
  });

  it.each([
    ["", "API 502: Porta cannot be reached."],
    ["<html><h1>nginx</h1></html>", "API 502: 502 Bad Gateway"],
    ['{"error":"Antigravity is away."}', "API 502: Antigravity is away."],
  ])("says why a request has failed, also after the answer %j", async (body, reason) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(body, { status: 502, statusText: "Bad Gateway" }),
      ),
    );

    const api = await loadApi();
    await expect(api.conversations()).rejects.toThrow(reason);
  });

  it("asks to update a server that does not know a path", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("404 Not Found", { status: 404 })),
    );

    const { request, ContractMismatchError } = await loadClient();
    const failure = request("/api/something/new");
    await expect(failure).rejects.toBeInstanceOf(ContractMismatchError);
    await expect(failure).rejects.toThrow(
      /^Your Porta server is older than this app\. Update the server, then reload this page\.$/,
    );
  });

  it.each([
    ["what it looked for", '{"error":"File not found"}', "File not found"],
    ["a server that is not Porta", "<h1>404 Not Found</h1>", "404"],
  ])("does not mistake it for an old server: %s", async (_what, body, detail) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(body, { status: 404 })),
    );

    const { request } = await loadClient();
    await expect(request("/api/files")).rejects.toMatchObject({
      status: 404,
      detail,
    });
  });

  it("keeps same-origin API calls rooted at /api when PORTA_BASE_PATH is set", async () => {
    const fetchStub = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchStub);

    const api = await loadApi({ PORTA_BASE_PATH: "/porta/" });
    await api.health();
    expect(fetchStub).toHaveBeenCalledWith(
      "/api/health",
      expect.objectContaining({
        headers: expect.objectContaining({ "Content-Type": "application/json" }),
      }),
    );
  });

  it("uses VITE_API_BASE when it is explicitly set", async () => {
    const fetchStub = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchStub);

    const api = await loadApi({
      PORTA_BASE_PATH: "/porta/",
      VITE_API_BASE: "https://api.example.test",
    });
    await api.health();
    expect(fetchStub).toHaveBeenCalledWith(
      "https://api.example.test/api/health",
      expect.anything(),
    );
  });

  it.each([
    [{}, `ws://${window.location.host}/api/x`],
    [{ VITE_API_BASE: "https://api.example.test" }, "wss://api.example.test/api/x"],
  ])("opens sockets next to the API with %j", async (env, url) => {
    const { webSocketUrl } = await loadClient(env);

    expect(webSocketUrl("/api/x")).toBe(url);
  });

  it("sends the selected target engine on API requests", async () => {
    localStorage.setItem(
      "porta:settings",
      JSON.stringify({ targetApp: "antigravity-ide" }),
    );
    const fetchStub = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ trajectorySummaries: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchStub);

    const api = await loadApi();
    await api.conversations();

    expect(fetchStub).toHaveBeenCalledWith(
      "/api/conversations",
      expect.objectContaining({
        cache: "no-store",
        headers: expect.objectContaining({
          "x-porta-target-app": "antigravity-ide",
        }),
      }),
    );
  });

  describe("transcripts", () => {
    function stubFetch(status: number, body: string, contentType: string) {
      const fetchStub = vi.fn().mockResolvedValue(
        new Response(body, { status, headers: { "Content-Type": contentType } }),
      );
      vi.stubGlobal("fetch", fetchStub);
      return fetchStub;
    }

    it("requests a window of items", async () => {
      const page = { contractVersion: 1, offset: 50, items: [{ kind: "hidden" }] };
      const fetchStub = stubFetch(200, JSON.stringify(page), "application/json");

      const api = await loadApi();
      await expect(api.getItems("cascade-1", 50, 100)).resolves.toEqual(page);
      expect(fetchStub).toHaveBeenCalledWith(
        "/api/conversations/cascade-1/items?offset=50&limit=100",
        expect.anything(),
      );
    });

    it.each([
      [
        "asks to update a server from before the contract",
        { status: "ok" },
        "Your Porta server is older than this app. Update the server, then reload this page.",
      ],
      [
        "says how to switch on Antigravity",
        { status: "ok", contractVersion: 1 },
        "Antigravity is off on your Porta server. To use it, add antigravity to PORTA_AGENTS in the .env file of Porta there, and restart it.",
      ],
    ])("%s when it has no items", async (_, health, message) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          url.endsWith("/api/health")
            ? Response.json(health)
            : new Response("404 Not Found", { status: 404 }),
        ),
      );

      const api = await loadApi();
      await expect(api.getItems("cascade-1", 0)).rejects.toThrow(
        expect.objectContaining({ message }),
      );
    });

    it.each([
      [0, "Your Porta server is older than this app."],
      [2, "This app is older than your Porta server."],
    ])("does not read contract version %s", async (contractVersion, message) => {
      stubFetch(
        200,
        JSON.stringify({ contractVersion, offset: 0, items: [] }),
        "application/json",
      );

      const api = await loadApi();
      await expect(api.getItems("cascade-1", 0)).rejects.toThrow(message);
    });

    it("keeps other errors apart from an old server", async () => {
      stubFetch(503, JSON.stringify({ error: "No server" }), "application/json");

      const api = await loadApi();
      await expect(api.getItems("cascade-1", 0)).rejects.toMatchObject({
        message: "API 503: No server",
        status: 503,
        detail: "No server",
      });
    });

    it("sends the answer to a request", async () => {
      const fetchStub = stubFetch(200, "{}", "application/json");
      const answer = { approvalId: "a-1", response: { optionId: "allow" } };

      const api = await loadApi();
      await api.respondToApproval("cascade-1", answer);

      expect(fetchStub).toHaveBeenCalledWith(
        "/api/conversations/cascade-1/approvals",
        expect.objectContaining({ method: "POST", body: JSON.stringify(answer) }),
      );
    });
  });
});
