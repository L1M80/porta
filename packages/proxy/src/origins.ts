/** Which web pages may use Porta, and under which names it answers. */

import type { IncomingHttpHeaders } from "node:http";
import { isIP } from "node:net";
import { hostname } from "node:os";

const splitList = (value = ""): string[] =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

/**
 * The pages that may use Porta from another address: the web app of this
 * machine, and what `PORTA_CORS_ORIGINS` adds. What runs on another port of
 * this machine is another program, so it is none of them.
 */
export function getAllowedOrigins(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const port = env.PORTA_WEB_PORT || "3070";
  const hosts = ["localhost", "127.0.0.1", env.PORTA_HOST?.trim() ?? ""];
  const own = hosts
    .map((host) => (isIP(host) === 6 ? `[${host}]` : host))
    .flatMap((host) => [`http://${host}:${port}`, `https://${host}:${port}`]);
  return [...own, ...splitList(env.PORTA_CORS_ORIGINS)]
    .filter((url) => URL.canParse(url))
    .map(toOrigin);
}

/** The address in the way browsers write it, such as without a last slash. */
function toOrigin(url: string): string {
  const { origin, href } = new URL(url);
  if (origin !== "null") return origin;
  // "null" is what every sandboxed frame calls itself. It is also the origin of
  // "localhost:3070", where the scheme is missing, and of a browser extension.
  // Such an entry stays as it is written, because "file://" is an origin and
  // "file:///" is none, unless it has characters that a header cannot hold.
  return /^[!-~]+$/.test(url) ? url : href;
}

/** The host names from `PORTA_ALLOWED_HOSTS`. "*" stands for all of them. */
export function getAllowedHosts(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return splitList(env.PORTA_ALLOWED_HOSTS?.toLowerCase()).map((host) =>
    host === "true" || host === "all" ? "*" : host,
  );
}

/** An address, this machine itself, or a name that the user has set up. */
function isKnownName(
  name: string,
  allowedOrigins: string[],
  allowedHosts: string[],
): boolean {
  // An https:// address says nothing about its name over plain HTTP, where no
  // browser checks whose name it is.
  const isNamedBy = (origin: string) =>
    origin.startsWith("http:") && new URL(origin).hostname === name;
  return (
    isIP(name.replace(/^\[|\]$/g, "")) !== 0 ||
    /^(.+\.)?localhost\.?$/.test(name) ||
    allowedHosts.includes("*") ||
    allowedHosts.includes(name) ||
    allowedOrigins.some(isNamedBy)
  );
}

/**
 * Whether the page that sends a request may use Porta. A program is no page,
 * and names no origin.
 *
 * The web app may, wherever somebody opens it: its page comes from the same
 * address that it sends its requests to. A website that points its own name at
 * this machine looks the same, so the name has to be known. Over HTTPS it is
 * enough that the browser has checked whose name it is.
 */
export function isAllowedPage(
  headers: IncomingHttpHeaders,
  allowedOrigins: string[],
  allowedHosts: string[],
): boolean {
  const { origin } = headers;
  if (!origin || allowedOrigins.includes(origin)) return true;
  if (!URL.canParse(origin)) return false;
  const page = new URL(origin);
  return (
    isSameAddress(page, headers) &&
    (page.protocol === "https:" ||
      isKnownName(page.hostname, allowedOrigins, allowedHosts))
  );
}

/**
 * The server of the web app says in `X-Forwarded-Host` which address it was
 * asked for. Other websites cannot send this header, nor `Sec-Fetch-Site`, which
 * is what the browser itself says about the two addresses.
 */
function isSameAddress(page: URL, headers: IncomingHttpHeaders): boolean {
  if (headers["sec-fetch-site"] === "same-origin") return true;
  const asked = String(headers["x-forwarded-host"] ?? headers.host);
  const url = `${page.protocol}//${asked.split(",")[0]}`;
  return URL.canParse(url) && new URL(url).host === page.host;
}

/** Names that no website can have: single words and private endings. */
const PRIVATE_NAME = /^[^.]+\.?$|\.(local|internal|lan|home\.arpa|ts\.net)\.?$/;
/** Every device in the network can take such a name and say where it leads. */
const DEVICE_NAME = /^([^.]+)\.local\.?$/;

/**
 * Whether Porta answers a request to this `Host` header.
 *
 * A website can point its own name at the machine Porta runs on. The browser
 * then takes Porta for a part of that website and lets its scripts read every
 * answer. Such a request names Porta's own port. Another port belongs to a
 * tunnel or another server in front of Porta, and those need no setting. A port
 * that is only forwarded, as with "ssh -L", looks the same. There, such a page
 * can still read, but change nothing.
 */
export function isAllowedHost(
  host: string,
  port: number,
  allowedOrigins: string[],
  allowedHosts: string[],
  isLocalOnly = false,
): boolean {
  if (!URL.canParse(`http://${host}`)) return false;
  const { port: named, hostname: name } = new URL(`http://${host}`);
  if (Number(named || 80) !== port) return true;
  if (isKnownName(name, allowedOrigins, allowedHosts)) return true;

  // In a foreign network, somebody else says where the private names lead. They
  // can lead to this machine as well, although nobody needs one to get here.
  if (isLocalOnly || !PRIVATE_NAME.test(name)) return false;
  const device = DEVICE_NAME.exec(name)?.[1];
  return !device || device === hostname().split(".")[0].toLowerCase();
}
