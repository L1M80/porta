import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AntigravityOffError, api, ContractMismatchError } from "../api/client";
import { reportPresence } from "../api/presence";
import { CONTRACT_VERSION } from "../contract";
import { useTranscriptStream } from "../hooks/useTranscriptStream";
import type { TranscriptFrame, TranscriptItem } from "../contract";

vi.mock("../api/presence");

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState !== MockWebSocket.CONNECTING) return;
      this.readyState = MockWebSocket.OPEN;
      this.onopen?.(new Event("open"));
    });
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    if (this.readyState >= MockWebSocket.CLOSING) return;
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new Event("close"));
  }
}

const OLDER_SERVER =
  "Your Porta server is older than this app. Update the server, then reload this page.";

/** Items whose text is their position in the transcript. */
function range(from: number, to: number): TranscriptItem[] {
  return Array.from({ length: to - from }, (_, index) => ({
    kind: "agent_message",
    text: String(from + index),
  }));
}

/** Items of one run. After an undo, another run can take their places. */
function run(name: string, from: number, to: number): TranscriptItem[] {
  return Array.from({ length: to - from }, (_, index) => {
    const label = `${name} ${from + index}`;
    return { kind: "agent_message", text: label, createdAt: label };
  });
}

function texts(items: TranscriptItem[]): string[] {
  return items.map((item) => ("text" in item ? item.text : item.kind));
}

function page(offset: number, items: TranscriptItem[]) {
  return { contractVersion: CONTRACT_VERSION, offset, items };
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: hidden,
  });
}

function changeVisibility(hidden: boolean) {
  act(() => {
    setHidden(hidden);
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function receive(frame: TranscriptFrame) {
  act(() => {
    MockWebSocket.instances
      .at(-1)!
      .onmessage?.(
        new MessageEvent("message", { data: JSON.stringify(frame) }),
      );
  });
}

function stream(total = 0, onIdle?: () => void, keepAliveWhenHidden?: boolean) {
  return renderHook(() =>
    useTranscriptStream("cascade-1", total, onIdle, keepAliveWhenHidden),
  );
}

/** Renders the hook and waits until its socket has sent the first message. */
async function connected(...args: Parameters<typeof stream>) {
  const hook = stream(...args);
  await waitFor(() => {
    expect(MockWebSocket.instances.at(-1)?.sent).toHaveLength(1);
  });
  return hook;
}

/** The line breaks, or a new connection is refused. */
function drop() {
  act(() => MockWebSocket.instances.at(-1)!.close());
}

/** The pause before another try. */
const PAUSE_MS = 2_000;

/** Where the last socket was last asked to follow on from. */
function lastSync() {
  return JSON.parse(MockWebSocket.instances.at(-1)!.sent.at(-1)!);
}

describe("useTranscriptStream", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    sessionStorage.clear();
    vi.restoreAllMocks();
    vi.stubGlobal("WebSocket", MockWebSocket as unknown as typeof WebSocket);
    setHidden(false);
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setHidden(false);
  });

  describe("loading", () => {
    it("asks for the tail when the length is unknown", async () => {
      const getItems = vi.spyOn(api, "getItems").mockResolvedValue(page(0, []));

      await connected(0);

      expect(getItems).toHaveBeenCalledExactlyOnceWith(
        "cascade-1",
        0,
        undefined,
        100,
      );
      expect(lastSync()).toEqual({ type: "sync", fromOffset: 0 });
    });

    it("loads the last page and follows on from its end", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(150, range(150, 252)));

      const { result } = await connected(250);

      expect(getItems).toHaveBeenCalledExactlyOnceWith("cascade-1", 150);
      expect(result.current).toMatchObject({
        offset: 150,
        loading: false,
        hasMore: true,
        versionProblem: null,
      });
      expect(texts(result.current.items)).toEqual(texts(range(150, 252)));
      expect(lastSync()).toEqual({ type: "sync", fromOffset: 252 });
    });

    it("loads older items above the window", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(150, range(150, 250)));
      const { result } = await connected(250);

      getItems.mockResolvedValue(page(50, range(50, 150)));
      await act(async () => {
        expect(await result.current.loadOlder()).toBe(100);
      });
      expect(getItems).toHaveBeenLastCalledWith("cascade-1", 50, 100);
      expect(result.current).toMatchObject({ offset: 50, hasMore: true });

      getItems.mockResolvedValue(page(0, range(0, 50)));
      await act(async () => {
        expect(await result.current.loadOlder()).toBe(50);
      });
      expect(getItems).toHaveBeenLastCalledWith("cascade-1", 0, 50);
      expect(texts(result.current.items)).toEqual(texts(range(0, 250)));
      expect(result.current).toMatchObject({ offset: 0, hasMore: false });
    });

    it("does not mix up positions when older items are gone meanwhile", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(150, range(150, 250)));
      const { result } = await connected(250);

      // Somebody took back all but 80 of them.
      getItems.mockResolvedValue(page(50, range(50, 80)));
      await act(async () => {
        expect(await result.current.loadOlder()).toBe(0);
      });
      expect(result.current.offset).toBe(150);

      // The same happens while the request is on its way.
      let answer!: (older: ReturnType<typeof page>) => void;
      getItems.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const older = result.current.loadOlder();
      receive({ type: "items", offset: 60, items: range(60, 80) });
      await act(async () => {
        answer(page(50, range(50, 150)));
        expect(await older).toBe(0);
      });
      expect(result.current.offset).toBe(60);
      expect(texts(result.current.items)).toEqual(texts(range(60, 80)));
    });

    it("tries again when a request fails", async () => {
      vi.useFakeTimers();
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const getItems = vi
        .spyOn(api, "getItems")
        .mockRejectedValue(new TypeError("Failed to fetch"));

      const { result } = stream();
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(result.current).toMatchObject({
        loading: false,
        loadFailed: true,
        problem: "Porta cannot be reached. Trying again…",
        versionProblem: null,
      });
      expect(log).toHaveBeenCalledOnce();

      await act(() => vi.advanceTimersByTimeAsync(3 * PAUSE_MS));
      expect(getItems).toHaveBeenCalledTimes(4);

      getItems.mockResolvedValue(page(0, range(0, 2)));
      await act(() => vi.advanceTimersByTimeAsync(PAUSE_MS));
      expect(result.current).toMatchObject({
        loadFailed: false,
        problem: undefined,
      });
      expect(texts(result.current.items)).toEqual(["0", "1"]);
      expect(lastSync()).toEqual({ type: "sync", fromOffset: 2 });
    });
  });

  describe("live frames", () => {
    it("replaces the overlap and adds what is new", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(150, range(150, 153)));
      const { result } = await connected(153);

      receive({
        type: "items",
        offset: 152,
        items: [{ kind: "agent_message", text: "changed" }, ...range(153, 155)],
      });
      receive({ type: "items", offset: 155, items: range(155, 156) });

      expect(texts(result.current.items)).toEqual([
        "150",
        "151",
        "changed",
        "153",
        "154",
        "155",
      ]);
      expect(result.current.offset).toBe(150);
    });

    it("drops what no longer exists after the frame", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(0, range(0, 5)));
      const { result } = await connected(5);

      receive({ type: "items", offset: 2, items: range(2, 3) });

      expect(texts(result.current.items)).toEqual(["0", "1", "2"]);
    });

    it("starts over when the transcript ends before the loaded window", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(150, range(150, 153)));
      const { result } = await connected(153);

      receive({ type: "items", offset: 20, items: range(20, 40) });

      expect(texts(result.current.items)).toEqual(texts(range(20, 40)));
      expect(result.current).toMatchObject({ offset: 20, hasMore: true });
    });

    it("starts over when another run has taken the place of the loaded one", async () => {
      // Not every item has a time.
      const loaded = run("old", 0, 100);
      delete loaded[98].createdAt;
      vi.spyOn(api, "getItems").mockResolvedValue(page(0, loaded));
      const { result } = await connected(100);

      const same = run("old", 97, 110);
      delete same[0].createdAt;
      receive({ type: "items", offset: 97, items: same });
      expect(texts(result.current.items)).toEqual(texts(run("old", 0, 110)));

      // Nobody knows how many of the items before the frame are still there.
      const other = run("new", 90, 111);
      delete other[0].createdAt;
      receive({ type: "items", offset: 90, items: other });
      expect(texts(result.current.items)).toEqual(texts(other));
      expect(result.current).toMatchObject({ offset: 90, hasMore: true });
    });

    it("ignores empty frames", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(150, range(150, 153)));
      const { result } = await connected(153);

      receive({ type: "items", offset: 151, items: [] });

      expect(texts(result.current.items)).toEqual(texts(range(150, 153)));
    });

    it("asks for the items in between when a frame starts later", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(50, range(50, 150)));
      const { result } = await connected(150);

      receive({ type: "items", offset: 190, items: range(190, 210) });
      expect(texts(result.current.items)).toEqual(texts(range(50, 150)));
      expect(MockWebSocket.instances.at(-1)!.sent).toHaveLength(2);
      expect(lastSync()).toEqual({ type: "sync", fromOffset: 150 });

      receive({ type: "items", offset: 130, items: range(130, 210) });
      expect(texts(result.current.items)).toEqual(texts(range(50, 210)));
      expect(result.current.offset).toBe(50);
    });

    it("reports a run and calls back when it ends", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(0, []));
      const onIdle = vi.fn();
      const { result } = await connected(0, onIdle);

      receive({ type: "status", running: true });
      expect(result.current.wsRunning).toBe(true);
      expect(onIdle).not.toHaveBeenCalled();

      receive({ type: "status", running: false });
      expect(result.current.wsRunning).toBe(false);
      expect(onIdle).toHaveBeenCalledOnce();
    });
  });

  describe("refreshing", () => {
    it("merges the latest page and keeps the items around it", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(150, range(150, 250)));
      const { result } = await connected(250);
      getItems.mockResolvedValue(page(50, range(50, 150)));
      await act(async () => {
        await result.current.loadOlder();
      });
      receive({ type: "items", offset: 250, items: range(250, 252) });

      const changed = range(150, 250);
      changed[0] = { kind: "agent_message", text: "changed" };
      getItems.mockResolvedValue(page(150, changed));
      await act(async () => result.current.refresh());

      expect(result.current.offset).toBe(50);
      expect(texts(result.current.items)).toEqual([
        ...texts(range(50, 150)),
        "changed",
        ...texts(range(151, 252)),
      ]);
      // The page can be older than the last frame.
      expect(lastSync()).toEqual({ type: "sync", fromOffset: 252 });
    });

    it("keeps what has come since the page was asked for", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(0, range(0, 9)));
      const { result } = await connected(9);
      receive({ type: "items", offset: 1, items: range(1, 9) });
      let answer!: (latest: ReturnType<typeof page>) => void;
      getItems.mockImplementation(
        () => new Promise((resolve) => (answer = resolve)),
      );

      const changed: TranscriptItem = {
        kind: "agent_message",
        text: "changed",
      };

      // Somebody takes back all but three, then all but two.
      act(() => result.current.refresh());
      receive({ type: "items", offset: 2, items: [changed] });
      const before = [...range(0, 1), changed, ...range(2, 9)];
      await act(async () => answer(page(0, before)));
      expect(texts(result.current.items)).toEqual(["0", "changed", "changed"]);
      expect(lastSync()).toEqual({ type: "sync", fromOffset: 3 });

      act(() => result.current.refresh());
      receive({ type: "items", offset: 1, items: range(1, 2) });
      await act(async () => answer(page(5, range(5, 15))));
      expect(texts(result.current.items)).toEqual(["0", "1"]);
    });

    it("tells from the page or the frame which of two runs is the last one", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(0, run("first", 0, 50)));
      const { result } = await connected(50);

      getItems.mockResolvedValue(page(20, run("second", 20, 40)));
      await act(async () => result.current.refresh());
      expect(texts(result.current.items)).toEqual(texts(run("second", 20, 40)));
      expect(result.current.offset).toBe(20);

      let answer!: (latest: ReturnType<typeof page>) => void;
      getItems.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      act(() => result.current.refresh());
      receive({ type: "items", offset: 30, items: run("third", 30, 45) });
      await act(async () => answer(page(20, run("second", 20, 40))));
      expect(texts(result.current.items)).toEqual(texts(run("third", 30, 45)));
      expect(result.current.offset).toBe(30);
    });

    it.each([
      ["after", 300, 400],
      ["right after", 150, 250],
      ["before", 0, 49],
    ])(
      "takes the latest page alone when it lies %s the window",
      async (_where, from, to) => {
        const getItems = vi
          .spyOn(api, "getItems")
          .mockResolvedValue(page(50, range(50, 150)));
        const { result } = await connected(150);

        getItems.mockResolvedValue(page(from, range(from, to)));
        await act(async () => result.current.refresh());

        expect(texts(result.current.items)).toEqual(texts(range(from, to)));
        expect(result.current).toMatchObject({
          offset: from,
          hasMore: from > 0,
        });
      },
    );

    it("keeps the items when the sidebar expects more than there are", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(0, range(0, 20)));
      const { result } = await connected(250);

      getItems.mockResolvedValue(page(150, []));
      await act(async () => result.current.refresh());

      expect(texts(result.current.items)).toEqual(texts(range(0, 20)));
      expect(result.current.offset).toBe(0);
    });

    it("starts from nothing after a hard refresh", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(0, range(0, 5)));
      const { result } = await connected(5);

      getItems.mockResolvedValue(page(0, range(0, 2)));
      act(() => result.current.hardRefresh());
      expect(result.current).toMatchObject({ items: [], loading: true });
      expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);

      await waitFor(() => expect(MockWebSocket.instances).toHaveLength(2));
      expect(texts(result.current.items)).toEqual(["0", "1"]);
      await waitFor(() => {
        expect(lastSync()).toEqual({ type: "sync", fromOffset: 2 });
      });
    });

    it("finds the last page again when a revert removed more than a page", async () => {
      let length = 250;
      vi.spyOn(api, "getItems").mockImplementation(
        async (_id, offset = 0, _limit, tail) => {
          const start = tail ? Math.max(0, length - tail) : offset;
          return page(start, range(start, Math.max(start, length)));
        },
      );
      // The count from the sidebar stays at 250.
      const { result } = await connected(250);

      length = 120;
      act(() => result.current.hardRefresh());

      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(texts(result.current.items)).toEqual(texts(range(20, 120)));
      expect(result.current).toMatchObject({ offset: 20, hasMore: true });
    });
  });

  describe("cache", () => {
    const cachedPage = JSON.stringify({ offset: 42, items: range(42, 43) });

    it("shows the cached window while the first request is pending", () => {
      sessionStorage.setItem("porta:items:v1:cascade-1", cachedPage);
      vi.spyOn(api, "getItems").mockReturnValue(new Promise(() => {}));

      const { result } = stream();

      expect(texts(result.current.items)).toEqual(["42"]);
      expect(result.current).toMatchObject({
        offset: 42,
        loading: false,
        hasMore: true,
      });
    });

    it("writes every change of the window", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(42, range(42, 43)));
      await connected(43);
      receive({ type: "items", offset: 43, items: range(43, 44) });

      expect(
        JSON.parse(sessionStorage.getItem("porta:items:v1:cascade-1")!),
      ).toEqual({ offset: 42, items: range(42, 44) });
    });

    it("does not read the native steps that an older app cached", () => {
      sessionStorage.setItem(
        "porta:steps:all:cascade-1",
        JSON.stringify({
          offset: 0,
          steps: [{ type: "USER_INPUT" }],
          items: [{ type: "USER_INPUT" }],
        }),
      );
      vi.spyOn(api, "getItems").mockReturnValue(new Promise(() => {}));

      const { result } = stream();

      expect(result.current).toMatchObject({ items: [], loading: true });
    });
  });

  describe("connection", () => {
    it("asks for contract frames", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(0, []));

      await connected();

      const path = "/api/conversations/cascade-1/ws?contract=1";
      expect(MockWebSocket.instances[0].url).toMatch(/^ws:/);
      expect(MockWebSocket.instances[0].url.endsWith(path)).toBe(true);
    });

    it("tells the server on each connection whether somebody looks", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(0, []));
      await connected();
      const [first] = MockWebSocket.instances;
      expect(reportPresence).toHaveBeenLastCalledWith(first);

      changeVisibility(true);
      changeVisibility(false);
      await waitFor(() => expect(MockWebSocket.instances).toHaveLength(2));
      const [, second] = MockWebSocket.instances;
      expect(reportPresence).toHaveBeenLastCalledWith(second);
    });

    it("reconnects on resume even when the conversation is idle", async () => {
      const getItems = vi.spyOn(api, "getItems").mockResolvedValue(page(0, []));
      await connected();

      changeVisibility(true);
      expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);

      changeVisibility(false);
      await waitFor(() => expect(MockWebSocket.instances).toHaveLength(2));
      expect(getItems).toHaveBeenCalledTimes(2);
      expect(MockWebSocket.instances[1].url).toBe(
        MockWebSocket.instances[0].url,
      );
    });

    it("follows on from the last item after a drop, without a word", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(0, range(0, 3)));
      const { result } = await connected(3);
      receive({ type: "items", offset: 3, items: range(3, 5) });

      vi.useFakeTimers();
      drop();
      await act(() => vi.advanceTimersByTimeAsync(PAUSE_MS));

      expect(MockWebSocket.instances).toHaveLength(2);
      expect(lastSync()).toEqual({ type: "sync", fromOffset: 5 });
      expect(getItems).toHaveBeenCalledOnce();
      expect(result.current.loadFailed).toBe(false);
    });

    it("says that the line is down once the server does not answer either", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(0, range(0, 2)));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { result } = await connected(2);
      receive({
        type: "ready",
        contractVersion: CONTRACT_VERSION,
        stepCount: 2,
      });

      vi.useFakeTimers();
      getItems.mockRejectedValue(new TypeError("Failed to fetch"));
      drop();
      await act(() => vi.advanceTimersByTimeAsync(PAUSE_MS));
      drop();
      expect(result.current.loadFailed).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(PAUSE_MS));
      expect(result.current).toMatchObject({
        loadFailed: true,
        problem: "Porta cannot be reached. Trying again…",
      });
      expect(texts(result.current.items)).toEqual(["0", "1"]);

      getItems.mockResolvedValue(page(0, range(0, 3)));
      await act(() => vi.advanceTimersByTimeAsync(PAUSE_MS));
      expect(result.current.loadFailed).toBe(false);
      expect(texts(result.current.items)).toEqual(["0", "1", "2"]);
    });

    it("tries again when it cannot load on resume, but not while hidden", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockResolvedValue(page(0, range(0, 2)));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { result } = await connected(2);

      vi.useFakeTimers();
      changeVisibility(true);
      getItems.mockRejectedValue(new Error("offline"));
      changeVisibility(false);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(getItems).toHaveBeenCalledTimes(2);
      // The app can be awake before the network is.
      expect(result.current.loadFailed).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(PAUSE_MS));
      expect(getItems).toHaveBeenCalledTimes(3);
      expect(result.current.loadFailed).toBe(true);
      expect(texts(result.current.items)).toEqual(["0", "1"]);

      changeVisibility(true);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(getItems).toHaveBeenCalledTimes(3);

      changeVisibility(false);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(getItems).toHaveBeenCalledTimes(4);
      expect(result.current.loadFailed).toBe(false);
      getItems.mockResolvedValue(page(0, range(0, 3)));
      await act(() => vi.advanceTimersByTimeAsync(PAUSE_MS));
      expect(texts(result.current.items)).toEqual(["0", "1", "2"]);
      expect(MockWebSocket.instances).toHaveLength(2);
    });

    it("stays connected while hidden for a page that shows notifications", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(0, []));
      const { result } = await connected(0, undefined, true);

      vi.useFakeTimers();
      changeVisibility(true);
      expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.OPEN);
      receive({ type: "items", offset: 0, items: range(0, 1) });
      expect(texts(result.current.items)).toEqual(["0"]);

      drop();
      await act(() => vi.advanceTimersByTimeAsync(PAUSE_MS));
      expect(MockWebSocket.instances).toHaveLength(2);
      expect(lastSync()).toEqual({ type: "sync", fromOffset: 1 });
    });
  });

  describe("a server with another contract", () => {
    it("asks to update an older server, even with a cached window", async () => {
      sessionStorage.setItem(
        "porta:items:v1:cascade-1",
        JSON.stringify({ offset: 0, items: range(0, 2) }),
      );
      vi.spyOn(api, "getItems").mockRejectedValue(new ContractMismatchError());

      const { result } = stream();

      await waitFor(() => {
        expect(result.current.versionProblem).toBe(OLDER_SERVER);
      });
      expect(result.current.loading).toBe(false);
      expect(MockWebSocket.instances).toHaveLength(0);
    });

    it("recovers on resume once the server was updated", async () => {
      const getItems = vi
        .spyOn(api, "getItems")
        .mockRejectedValue(new ContractMismatchError());
      const { result } = stream();
      await waitFor(() => {
        expect(result.current.versionProblem).toBe(OLDER_SERVER);
      });

      getItems.mockResolvedValue(page(0, range(0, 2)));
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });

      await waitFor(() => expect(result.current.versionProblem).toBeNull());
      expect(texts(result.current.items)).toEqual(["0", "1"]);
      expect(MockWebSocket.instances).toHaveLength(1);
    });

    it("says when the server leaves out Antigravity", async () => {
      vi.spyOn(api, "getItems").mockRejectedValue(new AntigravityOffError());
      const { result } = stream();
      await waitFor(() => {
        expect(result.current.versionProblem).toContain("Antigravity is off");
      });
    });

    it("stops when it reconnects to a newer server", async () => {
      vi.spyOn(api, "getItems").mockResolvedValue(page(0, range(0, 2)));
      const { result } = await connected(2);

      vi.useFakeTimers();
      receive({ type: "ready", contractVersion: 2, stepCount: 2 });
      await act(() => vi.advanceTimersByTimeAsync(10_000));

      expect(result.current.versionProblem).toBe(
        "This app is older than your Porta server. Update the app, then reload this page.",
      );
      expect(MockWebSocket.instances).toHaveLength(1);
      expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);
    });
  });
});
