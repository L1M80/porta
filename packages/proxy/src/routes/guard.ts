/**
 * Protects Porta from the other websites the user visits.
 *
 * They can make the browser send requests to Porta. The browser sends them
 * without asking only if they look like a plain form, so changes need a JSON
 * body. The origin is checked as well, where there is one: the Cloudflare Pages
 * function removes it.
 */

import type { IncomingHttpHeaders } from "node:http";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { knowsToken } from "../access.js";
import { HubError, invalid } from "../hub/errors.js";
import { ParseError, type Parser } from "../parse.js";

const MAX_BODY_BYTES = 1024 * 1024;
/** Five pictures and the longest text, as JSON. */
const MAX_MESSAGE_BYTES = 5 * 1024 * 1024;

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

const limitTo = (maxSize: number): MiddlewareHandler =>
  bodyLimit({
    maxSize,
    onError: (c) =>
      c.json({ error: "The request is too large.", code: "invalid" }, 413),
  });

export const limitBody = limitTo(MAX_BODY_BYTES);
/** For requests that can carry a message. */
export const limitMessage = limitTo(MAX_MESSAGE_BYTES);

export async function readBody<T>(c: Context, parse: Parser<T>): Promise<T> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw invalid("The request body is not valid JSON.");
  }
  try {
    return parse(body, "");
  } catch (err) {
    throw err instanceof ParseError ? invalid(`${err.message}.`) : err;
  }
}

/** A whole number from the query, kept between `min` and `max`. */
export function readNumber(
  c: Context,
  name: string,
  { fallback, min, max }: { fallback: number; min: number; max: number },
): number {
  const value = c.req.query(name);
  if (value === undefined) return fallback;
  if (!/^\d{1,15}$/.test(value))
    throw invalid(`${name} must be a whole number.`);
  return Math.min(max, Math.max(min, Number(value)));
}

/** Answers a refused request, and hides what an unexpected error contains. */
export function handleHubError(err: Error, c: Context): Response {
  if (err instanceof HubError) {
    return c.json({ error: err.message, code: err.code }, err.status);
  }
  console.error("[Porta Proxy Error]", err);
  return c.json({ error: "Internal Server Error" }, 500);
}
