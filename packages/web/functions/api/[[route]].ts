// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const onRequest: any = async (context: any) => {
    const { request, env } = context;

    // Determine the target API base URL from the environment.
    let apiBase = env.PORTA_API_BASE;
    if (!apiBase) {
        return new Response(JSON.stringify({ error: "Missing PORTA_API_BASE environment variable" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
        });
    }

    if (typeof apiBase === "string" && !apiBase.startsWith("http")) {
        apiBase = "https://" + apiBase;
    }

    // The browser sends the Cloudflare Access cookie with requests from any website, so a page
    // the user visits could otherwise make their agents act, or read along over a WebSocket. The
    // proxy cannot tell: it never sees the origin, which is removed below.
    const isChange = request.method !== "GET" && request.method !== "HEAD";
    const isSocket = request.headers.get("Upgrade")?.toLowerCase() === "websocket";
    const site = request.headers.get("Sec-Fetch-Site");
    if ((isChange || isSocket) && site === "cross-site") {
        return new Response(JSON.stringify({ error: "Porta does not accept this from another website" }), {
            status: 403,
            headers: { "Content-Type": "application/json" },
        });
    }

    const url = new URL(request.url);
    const targetUrl = new URL(url.pathname + url.search, apiBase);

    const headers = new Headers(request.headers);

    // 1. Inject Cloudflare Access Service Token credentials (if configured).
    if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
        headers.set("CF-Access-Client-Id", env.CF_ACCESS_CLIENT_ID);
        headers.set("CF-Access-Client-Secret", env.CF_ACCESS_CLIENT_SECRET);
    }

    // 2. Show the proxy its own access token (if it asks for one).
    if (env.PORTA_ACCESS_TOKEN && !headers.has("Authorization")) {
        headers.set("Authorization", `Bearer ${env.PORTA_ACCESS_TOKEN}`);
    }

    // Strip origin headers to avoid triggering CORS preflight issues on the target server.
    // Not every browser says from which site it opens a WebSocket. The proxy knows the origins
    // that may do so, so it gets to see the ones that are not this website.
    const isOwn = site === "same-origin" || headers.get("Origin") === url.origin;
    if (!isSocket || isOwn) headers.delete("Origin");
    headers.delete("Referer");

    const newRequest = new Request(targetUrl.toString(), {
        method: request.method,
        headers,
        body: isChange ? request.body : null,
        redirect: "manual"
    });

    const response = await fetch(newRequest);

    // Clone the response so we can modify the headers
    const finalResponse = new Response(response.body, response);
    
    // CRITICAL FIX: Cloudflare Access on the API backend might return a `Set-Cookie: CF_Authorization` 
    // because it processed the request. If we forward this cookie back to the browser, it OVERWRITES 
    // the user's frontend CF_Authorization cookie, immediately corrupting their frontend session!
    // This causes all subsequent frontend requests to be rejected by Cloudflare Access with a 302/403.
    finalResponse.headers.delete("Set-Cookie");
    
    return finalResponse;
};
