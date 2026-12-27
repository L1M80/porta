import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportPresence } from "../api/presence";
import { FakePush, KEYS } from "../test/push";

/** The connection of an open conversation. */
class FakeSocket extends EventTarget {
  readyState: number = WebSocket.CONNECTING;
  /** The endpoints that the server was told. */
  readonly told: unknown[] = [];
  /** Those who read the conversation. They were there before. */
  readonly reader = vi.fn();

  constructor() {
    super();
    this.addEventListener("message", this.reader);
  }

  send(data: string) {
    if (this.readyState !== WebSocket.OPEN) throw new Error("Not open");
    const { type, endpoint } = JSON.parse(data);
    expect(type).toBe("presence");
    this.told.push(endpoint);
  }

  open() {
    this.readyState = WebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  receive(frame: object) {
    const data = JSON.stringify(frame);
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  close() {
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new Event("close"));
  }
}

let push: FakePush;
let socket: FakeSocket;
/** The subscription of this browser. */
let endpoint: string;
let hasFocus: boolean;
let visibility: DocumentVisibilityState;
/** What people use to point at things. */
let pointer: "coarse" | "fine";

function focus(isFocused: boolean) {
  hasFocus = isFocused;
  window.dispatchEvent(new Event(isFocused ? "focus" : "blur"));
}
function show(isVisible: boolean) {
  visibility = isVisible ? "visible" : "hidden";
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}
/** Lets the browser look up the subscription. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

async function connect() {
  socket = new FakeSocket();
  reportPresence(socket as unknown as WebSocket);
  socket.open();
  await settle();
}

beforeEach(() => {
  push = new FakePush();
  ({ endpoint } = push.subscribeFor(KEYS[0]));
  hasFocus = true;
  visibility = "visible";
  pointer = "fine";
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === `(pointer: ${pointer})`,
  }));
  vi.spyOn(document, "hasFocus").mockImplementation(() => hasFocus);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
});

afterEach(() => {
  socket.close();
  push.remove();
  vi.restoreAllMocks();
});

describe("a page that shows a conversation", () => {
  it("tells which browser it is in while somebody looks at it", async () => {
    await connect();
    expect(socket.told).toEqual([endpoint]);
    focus(false);
    expect(socket.told).toEqual([endpoint, null]);
    focus(true);
    await settle();
    expect(socket.told).toEqual([endpoint, null, endpoint]);
  });

  it("waits for the connection", async () => {
    socket = new FakeSocket();
    reportPresence(socket as unknown as WebSocket);
    focus(true);
    await settle();
    socket.open();
    await settle();
    expect(socket.told).toEqual([endpoint]);
  });

  it("tells that it is gone before it closes the connection", async () => {
    await connect();
    const close = () => socket.close();
    document.addEventListener("visibilitychange", close, { once: true });
    show(false);
    expect(socket.told).toEqual([endpoint, null]);
  });

  it("does not repeat itself", async () => {
    await connect();
    focus(true);
    show(true);
    await settle();
    focus(false);
    show(false);
    expect(socket.told).toEqual([endpoint, null]);
  });

  it("says nothing when it is not in front from the beginning", async () => {
    hasFocus = false;
    await connect();
    expect(socket.told).toEqual([]);
  });

  it("is in front on a phone even if nobody has tapped on it", async () => {
    pointer = "coarse";
    hasFocus = false;
    await connect();
    expect(socket.told).toEqual([endpoint]);
    // They have put the keyboard away.
    focus(false);
    await settle();
    expect(socket.told).toEqual([endpoint]);
    show(false);
    expect(socket.told).toEqual([endpoint, null]);
  });

  it("says nothing when it is gone before it knows its subscription", async () => {
    socket = new FakeSocket();
    reportPresence(socket as unknown as WebSocket);
    socket.open();
    show(false);
    await settle();
    expect(socket.told).toEqual([]);
  });

  it("says nothing while notifications are off", async () => {
    push.subscription = null;
    await connect();
    focus(false);
    expect(socket.told).toEqual([]);

    // Somebody switches them on in another window.
    ({ endpoint } = push.subscribeFor(KEYS[0]));
    focus(true);
    await settle();
    expect(socket.told).toEqual([endpoint]);
  });

  it("tells it again when the server asks, wherever it is now", async () => {
    await connect();
    socket.receive({ type: "presence" });
    await settle();
    expect(socket.told).toEqual([endpoint, endpoint]);

    // No event has said so.
    hasFocus = false;
    socket.receive({ type: "presence" });
    expect(socket.told).toEqual([endpoint, endpoint, null]);
  });

  it("keeps the question from those who read the conversation", async () => {
    await connect();
    socket.receive({ type: "presence" });
    expect(socket.reader).not.toHaveBeenCalled();
    socket.receive({ type: "ready" });
    expect(socket.reader).toHaveBeenCalledOnce();
    await settle();
    expect(socket.told).toEqual([endpoint, endpoint]);
  });

  it("stops with its connection", async () => {
    await connect();
    const lookedUp = vi.spyOn(push, "getRegistration");
    socket.close();
    focus(true);
    show(true);
    await settle();
    expect(lookedUp).not.toHaveBeenCalled();
  });
});
