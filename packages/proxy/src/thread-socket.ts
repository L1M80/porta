/**
 * /api/threads/:id/ws?after=<seq>: live changes of one thread.
 *
 * The connection only delivers. Everything a client wants to do goes through
 * the REST API, so losing the connection never loses a message, and closing it
 * never stops an agent. All that a client says here is whether somebody has the
 * thread in front of them.
 */

import { WebSocketServer, type WebSocket } from "ws";
import { HubError } from "./hub/errors.js";
import type { ThreadHub } from "./hub/thread-hub.js";
import type { Presence } from "./push/presence.js";
import { refuseUpgrade, type UpgradeHandler } from "./upgrade.js";

const PING_MS = 25_000;
/** How often an open thread looks for turns made in the agents' clients. */
const REFRESH_MS = 10_000;
/** A client that falls this far behind has to connect again. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

export interface ThreadSocket {
  handleUpgrade: UpgradeHandler;
  close(): void;
}

export function createThreadSocket(
  hub: ThreadHub,
  presence: Presence,
): ThreadSocket {
  const server = new WebSocketServer({ noServer: true, maxPayload: 4_096 });

  return {
    handleUpgrade(req, socket, head) {
      const url = new URL(req.url ?? "", "http://localhost");
      const threadId = /^\/api\/threads\/([^/]+)\/ws$/.exec(url.pathname)?.[1];
      if (!threadId) return false;

      const after = url.searchParams.get("after") ?? "0";
      if (!/^\d{1,15}$/.test(after)) {
        refuseUpgrade(socket, "400 Bad Request");
      } else {
        const problem = problemWith(hub, threadId);
        if (problem) refuseUpgrade(socket, problem);
        else {
          server.handleUpgrade(req, socket, head, (ws) => {
            presence.follow(ws, threadId);
            deliver(hub, threadId, Number(after), ws);
          });
        }
      }
      return true;
    },

    close() {
      for (const ws of server.clients) ws.terminate();
      server.close();
    },
  };
}

function deliver(
  hub: ThreadHub,
  threadId: string,
  after: number,
  ws: WebSocket,
): void {
  let alive = true;
  const ping = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, PING_MS);
  const refresh = setInterval(() => void hub.refresh(threadId), REFRESH_MS);
  ws.on("pong", () => (alive = true));
  ws.on("error", () => ws.terminate());

  // What has happened so far is sent in one go. A client that cannot take it
  // now could not take it the next time either.
  let limit = Infinity;
  const unsubscribe = hub.subscribe(threadId, after, (frame) => {
    ws.send(JSON.stringify(frame));
    if (ws.bufferedAmount > limit) ws.terminate();
    // Nothing follows these. The client starts over or leaves.
    if (frame.type === "reset" || frame.type === "deleted") ws.close();
  });
  limit = ws.bufferedAmount + MAX_BUFFERED_BYTES;
  ws.on("close", () => {
    clearInterval(ping);
    clearInterval(refresh);
    unsubscribe();
  });
}

/** The status line for a thread that cannot be followed. */
function problemWith(hub: ThreadHub, threadId: string): string | undefined {
  try {
    hub.assertReadable(threadId);
    return undefined;
  } catch (err) {
    if (!(err instanceof HubError)) throw err;
    return err.status === 503 ? "503 Service Unavailable" : "404 Not Found";
  }
}
