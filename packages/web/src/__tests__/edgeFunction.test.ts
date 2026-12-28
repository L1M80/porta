import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequest } from "../../functions/api/[[route]]";

const PAGE = "https://porta.example.com";

/** Node wants to know how a body is sent. Cloudflare's runtime does not ask. */
class WorkerRequest extends Request {
  constructor(url: string, init?: RequestInit) {
    super(url, { duplex: "half", ...init } as RequestInit);
  }
}

describe("Cloudflare Pages API function", () => {
  const upstream = vi.fn(async (request: Request) => {
    void request;
    return Response.json(
      { ok: true },
      { headers: { "Set-Cookie": "CF_Authorization=other" } },
    );
  });

  beforeEach(() => {
    vi.stubGlobal("fetch", upstream);
    vi.stubGlobal("Request", WorkerRequest);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    upstream.mockClear();
  });

  const send = (
    init: RequestInit = {},
    path = "/api/threads",
    env: Record<string, string> = {},
  ): Promise<Response> =>
    onRequest({
      request: new WorkerRequest(PAGE + path, init),
      env: {
        PORTA_API_BASE: "api.example.com",
        CF_ACCESS_CLIENT_ID: "id",
        CF_ACCESS_CLIENT_SECRET: "secret",
        ...env,
      },
    });

  it("passes a request on with the credentials of the Access application", async () => {
    const response = await send(
      {
        method: "POST",
        body: '{"text":"Hello"}',
        headers: { "Sec-Fetch-Site": "same-origin", Origin: PAGE },
      },
      "/api/threads/th_1/messages?x=1",
    );

    expect(response.status).toBe(200);
    // This cookie would replace the one of the web app.
    expect(response.headers.get("Set-Cookie")).toBeNull();
    const [request] = upstream.mock.calls[0];
    expect(request.url).toBe(
      "https://api.example.com/api/threads/th_1/messages?x=1",
    );
    expect(request.headers.get("CF-Access-Client-Id")).toBe("id");
    expect(request.headers.get("CF-Access-Client-Secret")).toBe("secret");
    expect(request.headers.get("Origin")).toBeNull();
    expect(await request.text()).toBe('{"text":"Hello"}');
  });

  it.each(["POST", "PATCH", "PUT", "DELETE"])(
    "refuses a %s from another website, which the proxy could not recognize",
    async (method) => {
      const response = await send({
        method,
        headers: {
          "Sec-Fetch-Site": "cross-site",
          Origin: "https://evil.example",
        },
      });

      expect(response.status).toBe(403);
      expect(upstream).not.toHaveBeenCalled();
    },
  );

  describe("a WebSocket", () => {
    const connect = (headers: Record<string, string>) =>
      send(
        { headers: { Upgrade: "websocket", ...headers } },
        "/api/threads/th_1/ws?after=0",
      );

    it.each([
      ["the web app", { Origin: PAGE }],
      ["the web app under another name", { "Sec-Fetch-Site": "same-origin" }],
      ["another machine", {}],
    ])("from %s is passed on without an origin", async (_from, headers) => {
      const answer = await connect(headers);
      expect(answer.status).toBe(200);
      const [request] = upstream.mock.calls[0];
      expect(request.headers.get("Origin")).toBeNull();
    });

    it("from another website is refused", async () => {
      const answer = await connect({
        "Sec-Fetch-Site": "cross-site",
        Origin: "https://evil.example",
      });
      expect(answer.status).toBe(403);
      expect(upstream).not.toHaveBeenCalled();
    });

    it.each<Record<string, string>>([{}, { "Sec-Fetch-Site": "same-site" }])(
      "from another origin is left to the proxy, which knows the allowed ones",
      async (headers) => {
        // Chrome says nothing else about the site.
        await connect({ Origin: "https://evil.example", ...headers });
        const [request] = upstream.mock.calls[0];
        expect(request.headers.get("Origin")).toBe("https://evil.example");
      },
    );
  });

  it("shows the access token of a Porta that asks for one", async () => {
    await send({}, "/api/threads", { PORTA_ACCESS_TOKEN: "porta-token" });
    // A machine that connects has a token of its own.
    const headers = { Authorization: "Bearer machine" };
    await send({ headers }, "/api/environments/connect", {
      PORTA_ACCESS_TOKEN: "porta-token",
    });
    await send();
    expect(
      upstream.mock.calls.map(([request]) =>
        request.headers.get("Authorization"),
      ),
    ).toEqual(["Bearer porta-token", "Bearer machine", null]);
  });

  it("still answers when somebody follows a link to it", async () => {
    const response = await send({
      headers: { "Sec-Fetch-Site": "cross-site" },
    });

    expect(response.status).toBe(200);
  });

  it("does not depend on a header that older browsers do not send", async () => {
    const response = await send({ method: "POST", body: "{}" });

    expect(response.status).toBe(200);
  });
});
