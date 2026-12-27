import type { PresenceFrame, PresenceQuestion } from "../contract";
import { findSubscription } from "./push";

const QUESTION = JSON.stringify({
  type: "presence",
} satisfies PresenceQuestion);

/**
 * Somebody looks at this page, as far as a browser can tell. On a computer, it
 * can be in sight while they work in another window. A phone has no windows, and
 * a page there can lack the focus until somebody taps on it.
 */
const isInFront = () =>
  document.visibilityState === "visible" &&
  (document.hasFocus() || window.matchMedia("(pointer: coarse)").matches);

/**
 * Says through the connection of an open conversation whether somebody has it
 * in front of them, and again when the server asks. This browser gets no
 * notifications about it then. Others still do, since a computer that was left
 * on must not silence the phone.
 */
export function reportPresence(socket: WebSocket): void {
  /** What the server knows. Undefined when it wants to hear it again. */
  let told: PresenceFrame["endpoint"] | undefined = null;
  const tell = (endpoint: PresenceFrame["endpoint"]) => {
    if (endpoint === told || socket.readyState !== WebSocket.OPEN) return;
    told = endpoint;
    const frame: PresenceFrame = { type: "presence", endpoint };
    socket.send(JSON.stringify(frame));
  };
  const report = async () => {
    // Phones freeze a page as soon as it is gone. This cannot wait.
    if (!isInFront()) return tell(null);
    const subscription = await findSubscription();
    if (isInFront()) tell(subscription?.endpoint ?? null);
  };

  const closed = new AbortController();
  const { signal } = closed;
  socket.addEventListener("open", report, { signal });
  socket.addEventListener("close", () => closed.abort(), { signal });
  const answer = (event: MessageEvent) => {
    if (event.data !== QUESTION) return;
    // Everything else that comes this way is about the conversation.
    event.stopImmediatePropagation();
    told = undefined;
    void report();
  };
  window.addEventListener("focus", report, { signal });
  window.addEventListener("blur", report, { signal });
  // These come first this way. Those who read the conversation do not know the
  // question, and they close the connection as soon as the page is hidden.
  const first = { signal, capture: true };
  socket.addEventListener("message", answer, first);
  window.addEventListener("visibilitychange", report, first);
}
