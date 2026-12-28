import { BlockList, isIP } from "node:net";
import { isLoopbackHost } from "../exposure.js";
import { CONNECT_PATH } from "./link-protocol.js";

/** Tailscale encrypts everything between its addresses. */
const tailscale = new BlockList();
tailscale.addSubnet("100.64.0.0", 10);
tailscale.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");

/**
 * Turns the address of a Porta server into the one to connect to. Throws when
 * others in the network could read the token, unless that is allowed: with the
 * token they could answer in the name of this machine's agents.
 */
export function connectUrl(address: string, allowInsecure = false): URL {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (url?.protocol === "http:") url.protocol = "ws:";
  if (url?.protocol === "https:") url.protocol = "wss:";
  if (url?.protocol !== "ws:" && url?.protocol !== "wss:") {
    throw new Error(
      "The address of the Porta server is not valid. Use the form https://porta.example.com.",
    );
  }
  if (url.protocol === "ws:" && !allowInsecure && !isSafe(url.hostname)) {
    throw new Error(
      `Porta does not send its token to ${url.host} without encryption. Use https:// or the Tailscale IP address of the server. If you trust every device between here and there, set PORTA_CONNECT_INSECURE=1 instead.`,
    );
  }
  // The API is at the root, even when the web app is hosted under a path. The
  // query stays, because a gateway in front of the server may need it.
  url.pathname = CONNECT_PATH;
  url.hash = "";
  return url;
}

/** Names other than "localhost" do not count: they can lead anywhere. */
function isSafe(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  return (
    isLoopbackHost(host) ||
    (family !== 0 && tailscale.check(host, family === 6 ? "ipv6" : "ipv4"))
  );
}
