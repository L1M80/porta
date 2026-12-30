import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContractMismatchError, HttpError } from "../api/client";
import { reportPresence } from "../api/presence";
import { ThreadFeed } from "../api/threadFeed";
import { threadsApi } from "../api/threads";
import type {
  Message,
  MessagesPage,
  ThreadFrame,
  ThreadResponse,
} from "../contract";
import * as fixture from "../test/threads";

vi.mock("../api/presence");

class FakeSocket {
  static opened: FakeSocket[] = [];
  readonly url: string;
  closed = false;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeSocket.opened.push(this);
  }

  receive(...frames: ThreadFrame[]) {
    for (const frame of frames)
      this.onmessage?.({ data: JSON.stringify(frame) });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }
}

const message = (seq: number) => fixture.message(`m${seq}`, seq);

const response = (seq: number, ...messages: Message[]): ThreadResponse => ({
  ...fixture.snapshot({ seq, messages, hasMoreMessages: true }),
  contractVersion: 1,
});

const saved = (seq: number): ThreadFrame => ({
  type: "event",
  event: { type: "message.saved", message: message(seq), seq, at: "" },
});
const ready: ThreadFrame = { type: "ready", contractVersion: 1, seq: 5 };

let feed: ThreadFeed;
const ids = () => feed.getView().state?.messages.map(({ id }) => id);
const socket = () => FakeSocket.opened.at(-1)!;
/** Lets promises settle and timers run. */
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** Loses the connection, and does not get another one. */
async function lose() {
  feed.start();
  await pass();
  socket().close();
  await pass(1_000);
  return feed.getView();
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.opened = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  feed = new ThreadFeed("th_1");
});

afterEach(() => {
  feed.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ThreadFeed", () => {
  it("continues after the snapshot, and after a lost connection", async () => {
    const get = vi
      .spyOn(threadsApi, "get")
      .mockResolvedValue(response(5, message(5)));
    feed.start();
    await pass();
    expect(socket().url).toMatch(/\/api\/threads\/th_1\/ws\?after=5$/);
    socket().receive(ready, saved(6), saved(7));
    await pass(20);
    expect(ids()).toEqual(["m5", "m6", "m7"]);

    socket().close();
    await pass(1_000);
    expect(FakeSocket.opened).toHaveLength(2);
    expect(socket().url).toMatch(/after=7$/);
    socket().receive(ready, saved(8));
    await pass(20);
    expect(ids()).toEqual(["m5", "m6", "m7", "m8"]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("tells the server on each connection whether somebody looks", async () => {
    vi.spyOn(threadsApi, "get").mockResolvedValue(response(5, message(5)));
    feed.start();
    await pass();
    expect(reportPresence).toHaveBeenLastCalledWith(socket());
    socket().close();
    await pass(1_000);
    expect(FakeSocket.opened).toHaveLength(2);
    expect(reportPresence).toHaveBeenLastCalledWith(socket());
  });

  it("does not lose changes that arrive right before the connection ends", async () => {
    vi.spyOn(threadsApi, "get").mockResolvedValue(response(5, message(5)));
    feed.start();
    await pass();
    socket().receive(ready, saved(6));
    socket().close();
    expect(ids()).toEqual(["m5", "m6"]);
    await pass(1_000);
    expect(socket().url).toMatch(/after=6$/);
  });

  it("loads the thread again when a change is missing or the server says so", async () => {
    const get = vi
      .spyOn(threadsApi, "get")
      .mockResolvedValueOnce(response(5, message(5)))
      .mockResolvedValueOnce(response(9, message(9)))
      .mockResolvedValueOnce(response(12, message(12)));
    feed.start();
    await pass();
    socket().receive(ready, saved(7));
    await pass(20);
    expect(ids()).toEqual(["m9"]);
    socket().receive({ type: "reset" });
    await pass(20);
    expect(ids()).toEqual(["m12"]);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("accepts an off-page pin without losing older replies to the 500-message reload limit", async () => {
    const run = fixture.run("older", { status: "completed", replyId: "m2" });
    const approval = fixture.approval({ runId: run.id, status: "allowed" });
    const artifact = {
      id: "art_1",
      title: "Report",
      kind: "answer" as const,
      runId: run.id,
      participantId: run.participantId,
    };
    const history = Array.from({ length: 600 }, (_, i) => message(i + 101));
    history[49] = fixture.message("m150", 150, { authorId: "claude" });
    const get = vi
      .spyOn(threadsApi, "get")
      .mockResolvedValueOnce(response(700, ...history.slice(100)))
      .mockResolvedValueOnce(response(701, ...history.slice(100)));
    vi.spyOn(threadsApi, "olderMessages").mockResolvedValue({
      messages: history.slice(0, 100),
      hasMoreMessages: true,
      runs: [],
      approvals: [],
    });
    feed.start();
    await pass();
    await feed.loadOlder();
    const loaded = feed.getView().state!.messages;
    socket().receive(
      {
        type: "event",
        event: { type: "artifact.saved", artifact, seq: 701, at: "" },
        source: { run, approvals: [approval] },
      },
      {
        type: "draft",
        runId: "live",
        offset: 0,
        text: "Checking",
      },
    );
    await pass(20);
    const state = feed.getView().state!;
    expect(get).toHaveBeenCalledTimes(1);
    expect(state.messages).toBe(loaded);
    expect(state.messages[49].authorId).toBe("claude");
    expect(state.runs[run.id]).toEqual(run);
    expect(state.approvals[approval.id]).toEqual(approval);
    expect(state.artifacts).toEqual([artifact]);
    expect(state.drafts.live).toBe("Checking");
  });

  it("asks why when a connection was refused, and keeps the thread on screen", async () => {
    const get = vi
      .spyOn(threadsApi, "get")
      .mockResolvedValueOnce(response(5, message(5)))
      .mockRejectedValueOnce(
        new HttpError(503, "Porta is still loading its threads."),
      )
      .mockResolvedValueOnce(response(6, message(5), message(6)));
    expect(await lose()).toMatchObject({
      problem: "Porta is still loading its threads. Trying again…",
      ended: false,
    });
    expect(ids()).toEqual(["m5"]);
    await pass(2_000);
    expect(ids()).toEqual(["m5", "m6"]);
    expect(feed.getView().problem).toBeNull();
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("reads the whole page again when it cannot follow the changes", async () => {
    const completed = { ...message(3), text: "The whole answer" };
    const get = vi
      .spyOn(threadsApi, "get")
      .mockResolvedValueOnce(response(5, message(5)))
      .mockResolvedValueOnce(
        response(6, completed, message(4), message(5), message(6)),
      );
    vi.spyOn(threadsApi, "olderMessages").mockResolvedValue({
      messages: [message(3), message(4)],
      hasMoreMessages: true,
      runs: [],
      approvals: [],
    });
    feed.start();
    await pass();
    expect(get).toHaveBeenLastCalledWith("th_1", undefined);
    await feed.loadOlder();
    socket().receive({ type: "reset" });
    await pass(20);
    expect(get).toHaveBeenLastCalledWith("th_1", 3);
    expect(ids()).toEqual(["m3", "m4", "m5", "m6"]);
    // It was changed further up, where no page would bring it again.
    expect(feed.getView().state?.messages[0].text).toBe("The whole answer");
  });

  it("stops when the thread is gone or the versions do not match", async () => {
    vi.spyOn(threadsApi, "get").mockResolvedValue(response(5));
    feed.start();
    await pass();
    socket().receive({ type: "deleted" });
    await pass(20);
    expect(feed.getView()).toMatchObject({
      problem: "This thread was deleted.",
      ended: true,
    });
    feed.start();
    await pass(60_000);
    expect(FakeSocket.opened).toHaveLength(1);

    vi.mocked(threadsApi.get).mockRejectedValue(
      new HttpError(404, "Not found"),
    );
    feed = new ThreadFeed("th_2");
    feed.start();
    await pass(60_000);
    expect(feed.getView().problem).toBe("This thread does not exist.");

    vi.mocked(threadsApi.get).mockResolvedValue({
      ...response(5),
      contractVersion: 2,
    });
    feed = new ThreadFeed("th_3");
    feed.start();
    await pass(60_000);
    expect(feed.getView().problem).toBe(new ContractMismatchError(2).message);
  });

  it("does not try again on a server that has no threads yet", async () => {
    const tooOld = new ContractMismatchError();
    const get = vi.spyOn(threadsApi, "get").mockRejectedValue(tooOld);
    feed.start();
    await pass(60_000);
    expect(feed.getView()).toMatchObject({
      problem: tooOld.message,
      ended: true,
    });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("stops when the server was updated while the thread was open", async () => {
    vi.spyOn(threadsApi, "get").mockResolvedValue(response(5, message(5)));
    feed.start();
    await pass();
    feed.stop();
    feed.start();
    socket().receive({ ...ready, contractVersion: 2 } as ThreadFrame, saved(6));
    await pass(60_000);
    expect(feed.getView()).toMatchObject({
      problem: new ContractMismatchError(2).message,
      ended: true,
    });
    expect(ids()).toEqual(["m5"]);
    expect(socket().closed).toBe(true);
    expect(FakeSocket.opened).toHaveLength(2);
  });

  it("is quiet while stopped and catches up afterwards", async () => {
    vi.spyOn(threadsApi, "get").mockResolvedValue(response(5, message(5)));
    feed.start();
    await pass();
    feed.stop();
    await pass(60_000);
    expect(FakeSocket.opened).toHaveLength(1);
    feed.start();
    expect(socket().url).toMatch(/after=5$/);
    expect(FakeSocket.opened).toHaveLength(2);
  });

  it("does not say after a break what was wrong before", async () => {
    vi.spyOn(threadsApi, "get")
      .mockResolvedValueOnce(response(5, message(5)))
      .mockRejectedValue(new TypeError("Failed to fetch"));
    const { problem } = await lose();
    expect(problem).toBe("Porta cannot be reached. Trying again…");
    // A window that gets the focus is no break.
    feed.start();
    expect(feed.getView().problem).toBe(problem);

    feed.stop();
    feed.start();
    expect(feed.getView().problem).toBeNull();
    expect(ids()).toEqual(["m5"]);
  });

  it("ignores an answer that comes after it was stopped", async () => {
    let answer!: (response: ThreadResponse) => void;
    vi.spyOn(threadsApi, "get")
      .mockImplementationOnce(
        () => new Promise((resolve) => (answer = resolve)),
      )
      .mockResolvedValueOnce(response(6, message(6)));
    feed.start();
    feed.stop();
    feed.start();
    await pass();
    answer(response(5, message(5)));
    await pass();
    expect(ids()).toEqual(["m6"]);
    expect(FakeSocket.opened).toHaveLength(1);
  });

  it("adds older messages in front", async () => {
    vi.spyOn(threadsApi, "get").mockResolvedValue(response(5, message(5)));
    const older = vi.spyOn(threadsApi, "olderMessages").mockResolvedValue({
      messages: [message(3), message(4)],
      hasMoreMessages: false,
      runs: [],
      approvals: [],
    });
    feed.start();
    await pass();
    expect(await feed.loadOlder()).toBe(2);
    expect(older).toHaveBeenCalledWith("th_1", 5);
    expect(ids()).toEqual(["m3", "m4", "m5"]);
    expect(await feed.loadOlder()).toBe(0);
  });

  it("leaves out older messages when others are missing in between", async () => {
    vi.spyOn(threadsApi, "get")
      .mockResolvedValueOnce(response(5, message(5)))
      .mockResolvedValueOnce(response(90, message(90)));
    let answer!: (page: MessagesPage) => void;
    vi.spyOn(threadsApi, "olderMessages").mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    );
    feed.start();
    await pass();
    const loading = feed.loadOlder();
    socket().receive(ready, { type: "reset" });
    await pass(20);
    answer({
      messages: [message(4)],
      hasMoreMessages: false,
      runs: [],
      approvals: [],
    });
    expect(await loading).toBe(0);
    expect(ids()).toEqual(["m90"]);
    expect(feed.getView().state?.hasMoreMessages).toBe(true);
  });
});
