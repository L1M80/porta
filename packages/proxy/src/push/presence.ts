import { once } from "node:events";
import type { WebSocket } from "ws";
import type { PresenceFrame, PresenceQuestion } from "../contract/index.js";

/** How long a page may take to answer. */
const ANSWER_MS = 3_000;

const QUESTION = JSON.stringify({
  type: "presence",
} satisfies PresenceQuestion);

/**
 * Which browsers show a conversation to somebody right now. Each page says so
 * through the WebSocket that delivers the conversation, and nothing else is
 * known about it: a page whose connection is gone does not count.
 */
export class Presence {
  private readonly answerMs: number;
  private readonly pages = new Map<
    WebSocket,
    { conversationId: string; endpoint: string }
  >();

  constructor(answerMs = ANSWER_MS) {
    this.answerMs = answerMs;
  }

  /** Listens to a page that shows this conversation. */
  follow(ws: WebSocket, conversationId: string): void {
    ws.on("message", (data) => {
      const endpoint = readEndpoint(String(data));
      if (endpoint) this.pages.set(ws, { conversationId, endpoint });
      else if (endpoint === null) this.pages.delete(ws);
    });
    ws.on("close", () => this.pages.delete(ws));
  }

  /**
   * Whether the browser with this subscription has it in front of somebody. The
   * page has to say so again: a phone that went to sleep or into another network
   * leaves a connection behind that looks open for almost a minute.
   */
  async isAt(conversationId: string, endpoint: string): Promise<boolean> {
    const isInFront = (ws: WebSocket) => {
      const page = this.pages.get(ws);
      return (
        page?.conversationId === conversationId &&
        page.endpoint === endpoint &&
        ws.readyState === ws.OPEN
      );
    };
    const answers = [...this.pages.keys()].filter(isInFront).map(async (ws) => {
      ws.send(QUESTION);
      // Whatever it says, it is awake. If it is not in front, it says that.
      await once(ws, "message", { signal: AbortSignal.timeout(this.answerMs) });
      if (!isInFront(ws)) throw new Error("Somebody has left.");
    });
    return Promise.any(answers).then(
      () => true,
      () => false,
    );
  }
}

/** Undefined when the page says something else. */
function readEndpoint(data: string): PresenceFrame["endpoint"] | undefined {
  try {
    const { type, endpoint } = JSON.parse(data);
    if (type !== "presence") return undefined;
    return typeof endpoint === "string" ? endpoint : null;
  } catch {
    return undefined;
  }
}
