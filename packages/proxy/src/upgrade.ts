/** What every kind of WebSocket connection has in common before it opens. */

import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { knowsToken } from "./access.js";

/** Returns false when the request is for somebody else. */
export type UpgradeHandler = (
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => boolean;

/** Gives every request for a WebSocket to the first handler that takes it. */
export function handleUpgrades(
  server: { on: Function },
  handlers: UpgradeHandler[],
): void {
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Node passes on whatever the client sent as the URL.
    const isValid = URL.canParse(req.url ?? "", "http://localhost");
    let isTaken = false;
    try {
      isTaken = isValid && handlers.some((handle) => handle(req, socket, head));
    } catch (err) {
      // It would stop the server.
      console.error("[Porta Proxy Error]", err);
    }
    if (!isTaken) socket.destroy();
  });
}

/** Takes the requests that do not show Porta's access token. */
export function refuseUnknown(accessToken: string): UpgradeHandler {
  return (req, socket) => {
    if (knowsToken(accessToken, req)) return false;
    refuseUpgrade(socket, "401 Unauthorized");
    return true;
  };
}

/** Takes the requests of web pages that may not use Porta. */
export function refuseOtherPages(
  isAllowed: (headers: IncomingHttpHeaders) => boolean,
): UpgradeHandler {
  return ({ headers }, socket) => {
    if (isAllowed(headers)) return false;
    refuseUpgrade(socket, "403 Forbidden");
    return true;
  };
}

/** Answers with an HTTP error instead of a WebSocket. */
export function refuseUpgrade(
  socket: Duplex,
  status: string,
  headers = "",
): void {
  // Nothing else listens for errors here, and the client can hang up first.
  socket.on("error", () => socket.destroy());
  socket.once("finish", () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status}\r\n${headers}Connection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}
