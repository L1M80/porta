/**
 * Protects Porta from the other websites the user visits.
 *
 * They can make the browser send requests to Porta. The browser sends them
 * without asking only if they look like a plain form, so changes need a JSON
 * body. The origin is checked as well, where there is one: the Cloudflare Pages
 * function removes it.
 */

import type { IncomingHttpHeaders } from "node:http";
import type { MiddlewareHandler } from "hono";
import { knowsToken } from "../access.js";

/** `isAllowed` gets to know the `Host` header. */
export function guardHost(
  isAllowed: (host: string) => boolean,
): MiddlewareHandler {
  return async (c, next) => {
    const host = c.req.header("host");
    if (!host || isAllowed(host)) return next();
    const error = `Porta does not answer under the name ${host}. If this is your address, add its name to PORTA_ALLOWED_HOSTS and restart Porta.`;
    return c.json({ error, code: "forbidden_host" }, 403);
  };
}

/** Lets in who shows the access token, or everybody when there is none. */
export function guardAccess(accessToken?: string): MiddlewareHandler {
  return async (c, next) => {
    const request = { headers: c.req.header(), url: c.req.url };
    if (accessToken === undefined || knowsToken(accessToken, request))
      return next();
    // A program that watches Porta only has to know that it runs. The list is
    // for web apps, which count on it.
    if (c.req.path === "/api/health")
      return c.json({ status: "ok", languageServers: [] });
    const error = accessToken
      ? "Porta asks for its access token here. A web app that is hosted elsewhere needs it as PORTA_ACCESS_TOKEN too."
      : "Porta lets nobody in: PORTA_REQUIRE_AUTH is set, but PORTA_ACCESS_TOKEN is not.";
    return c.json({ error, code: "unauthorized" }, 401);
  };
}

/** `isAllowed` says whether the page that sends the request may use Porta. */
export function guardChanges(
  isAllowed: (headers: IncomingHttpHeaders) => boolean,
): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    if (!isAllowed(c.req.header())) {
      const error = `Porta does not accept changes from ${c.req.header("origin")}. If this is your address, add it to PORTA_CORS_ORIGINS and restart Porta.`;
      return c.json({ error, code: "forbidden_origin" }, 403);
    }
    const isJson = /^application\/json\b/i.test(
      c.req.header("content-type") ?? "",
    );
    if (c.req.method !== "DELETE" && !isJson) {
      return c.json(
        { error: "Send the request as JSON.", code: "invalid" },
        415,
      );
    }
    return next();
  };
}
