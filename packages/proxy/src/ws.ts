/**
 * Delivers conversations to clients over WebSocket.
 *
 * A client that asks for `?contract=1` gets the transcript in Porta's own
 * format. Any other client is an older web app and gets the native steps.
 */

import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import { isDeepStrictEqual } from "node:util";
import {
  followSteps,
  type StepListener,
} from "./adapters/antigravity/step-stream.js";
import { WindowTranslator } from "./adapters/antigravity/transcript.js";
import type { TranscriptFrame, TranscriptItem } from "./contract/index.js";
import { CONTRACT_VERSION } from "./contract/version.js";
import type { UpgradeHandler } from "./upgrade.js";

/** Transport keepalive interval (ms) for detecting dead idle sockets. */
const SOCKET_KEEPALIVE_INTERVAL = 25_000;

interface ConversationRequest {
  cascadeId: string;
  targetApp?: string;
  /** The client wants `TranscriptFrame`s. */
  contract?: boolean;
}

/** Undefined when the request is for something else. */
export function readConversationRequest({
  url: target = "",
  headers,
}: Pick<IncomingMessage, "url" | "headers">): ConversationRequest | undefined {
  const url = new URL(target, "http://localhost");
  const match = url.pathname.match(/^\/api\/conversations\/([^/]+)\/ws$/);
  if (!match) return undefined;

  const targetAppParam = url.searchParams.get("targetApp");
  const targetAppHeader = Array.isArray(headers["x-porta-target-app"])
    ? headers["x-porta-target-app"][0]
    : headers["x-porta-target-app"];
  const targetApp = targetAppParam || targetAppHeader || undefined;
  const contract = url.searchParams.has("contract") || undefined;

  return { cascadeId: match[1], targetApp, contract };
}

export function createConversationSocket(): UpgradeHandler {
  const wss = new WebSocketServer({ noServer: true });

  return (req, socket, head) => {
    const request = readConversationRequest(req);
    if (!request) return false;
    wss.handleUpgrade(req, socket, head, (ws) => deliver(ws, request));
    return true;
  };
}

function deliver(
  ws: WebSocket,
  { cascadeId, targetApp, contract }: ConversationRequest,
): void {
  const label = `ws:${cascadeId.slice(0, 8)}`;
  console.log(`[${label}] connected`);

  const items = contract ? itemSender(ws, cascadeId, targetApp) : undefined;
  const stream = followSteps(cascadeId, items ?? stepSender(ws), {
    label,
    targetApp,
  });

  let peerAlive = true;
  const keepAlive = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (!peerAlive) {
      console.warn(`[${label}] heartbeat timeout`);
      ws.terminate();
      return;
    }
    peerAlive = false;
    ws.ping();
  }, SOCKET_KEEPALIVE_INTERVAL);
  keepAlive.unref();

  const cleanup = () => {
    stream.stop();
    clearInterval(keepAlive);
  };

  ws.on("message", (raw) => {
    peerAlive = true;
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "sync" && typeof msg.fromOffset === "number") {
        items?.startOver();
        stream.sync(msg.fromOffset);
      } else if (msg.type === "refresh") {
        items?.startOver();
        stream.refresh();
      }
    } catch {}
  });
  ws.on("pong", () => {
    peerAlive = true;
  });
  ws.on("close", () => {
    console.log(`[${label}] closed`);
    cleanup();
  });
  ws.on("error", cleanup);
}

/** The format of web apps from before the contract. */
function stepSender(ws: WebSocket): StepListener {
  return {
    onReady: (stepCount) => send(ws, { type: "ready", stepCount }),
    onSteps: (offset, steps) => send(ws, { type: "steps", offset, steps }),
    onStatus: (running) => send(ws, { type: "status", running }),
  };
}

interface ItemWindow {
  offset: number;
  items: TranscriptItem[];
}

/**
 * Sends only what is new. The stream repeats the last steps with every look, and
 * pictures among them would block a slow line.
 */
function itemSender(
  ws: WebSocket,
  cascadeId: string,
  targetApp?: string,
): StepListener & { startOver(): void } {
  const translator = new WindowTranslator(cascadeId, targetApp);
  /** What the client has. Before it asks for the first time, it needs nothing. */
  let sent: ItemWindow | undefined;
  // Translating can wait for a lookup. Later frames have to wait with it.
  let queue = Promise.resolve();
  const enqueue = (
    frame: () => TranscriptFrame | Promise<TranscriptFrame | undefined>,
  ) => {
    queue = queue.then(async () => {
      const next = await frame();
      if (next) send(ws, next);
    });
  };
  return {
    /** The client asks for everything from some point on. */
    startOver() {
      queue = queue.then(() => {
        sent = { offset: 0, items: [] };
      });
    },
    onReady: (stepCount) =>
      enqueue(() => ({
        type: "ready",
        contractVersion: CONTRACT_VERSION,
        stepCount,
      })),
    onSteps: (offset, steps) =>
      enqueue(async () => {
        const window = {
          offset,
          items: await translator.translate(offset, steps),
        };
        const news = sent && changesIn(window, sent);
        if (sent) sent = window;
        return news && { type: "items", ...news };
      }),
    onStatus: (running) => enqueue(() => ({ type: "status", running })),
  };
}

/** The part of a window from the first item on that differs from what was sent. */
function changesIn(
  { offset, items }: ItemWindow,
  sent: ItemWindow,
): ItemWindow | undefined {
  let start = items.findIndex(
    (item, index) =>
      !isDeepStrictEqual(item, sent.items[offset + index - sent.offset]),
  );
  if (start < 0) {
    if (offset + items.length === sent.offset + sent.items.length)
      return undefined;
    // After an undo, the client has to hear where the end is now.
    start = items.length - 1;
  }
  // Another item stands there now. One before it shows that the rest has stayed.
  const known = sent.items[offset + start - sent.offset]?.createdAt;
  const createdAt = items[start]?.createdAt;
  if (known && createdAt && known !== createdAt)
    while (start > 0 && !items[--start].createdAt);
  return { offset: offset + start, items: items.slice(start) };
}

function send(ws: WebSocket, frame: object): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
}
