/**
 * Porta's own access token, for a server that others can reach as well.
 *
 * `PORTA_REQUIRE_AUTH` switches it on in two places: in front of the web app,
 * where people sign in and get a cookie, and here. The first alone would leave
 * out everybody who asks Porta's own port.
 *
 * The configuration of the web app uses this file too, so it imports nothing
 * of Porta.
 */

import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export const ACCESS_COOKIE = "porta_access";

/** Undefined when Porta does not ask. Empty when nobody can know the token. */
export function getRequiredToken(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const setting = env.PORTA_REQUIRE_AUTH?.trim() ?? "";
  if (/^(0|false|no|off)?$/i.test(setting)) return undefined;
  if (/^(1|true|yes|on)$/i.test(setting)) return env.PORTA_ACCESS_TOKEN ?? "";
  throw new Error(
    "PORTA_REQUIRE_AUTH must be one of 1/true/yes/on or 0/false/no/off.",
  );
}

/** Whether a request shows the token in a header, in the cookie or in its URL. */
export function knowsToken(
  token: string,
  { headers, url = "" }: Partial<Pick<IncomingMessage, "headers" | "url">>,
): boolean {
  const query = url.includes("?") ? url.slice(url.indexOf("?")) : "";
  const shown = [
    /^Bearer (.+)$/i.exec(headers?.authorization ?? "")?.[1],
    readCookie(headers?.cookie ?? ""),
    new URLSearchParams(query).get("access_token"),
  ];
  return (
    token !== "" && shown.some((value) => !!value && isEqual(value, token))
  );
}

function readCookie(header: string): string | undefined {
  const start = `${ACCESS_COOKIE}=`;
  const cookie = header
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(start));
  try {
    return cookie && decodeURIComponent(cookie.slice(start.length));
  } catch {
    return undefined; // It is not one that Porta has set.
  }
}

/** Takes the same time wherever the two differ. */
function isEqual(a: string, b: string): boolean {
  const [first, second] = [Buffer.from(a), Buffer.from(b)];
  return first.length === second.length && timingSafeEqual(first, second);
}
