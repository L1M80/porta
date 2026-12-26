import { beforeEach, describe, expect, it, vi } from "vitest";
import { Outbox } from "../api/outbox";
import { threadsApi } from "../api/threads";
import type { PostMessageRequest } from "../contract";
import { uploaded } from "../test/images";
import { message, snapshot } from "../test/threads";
import { fromSnapshot } from "../transforms/threadState";

vi.mock("../api/threads");

const post = vi.mocked(threadsApi.post);
const request = (id: string): PostMessageRequest => ({
  clientMessageId: id,
  text: `Text of ${id}`,
  to: ["codex"],
});
/** The thread after event `seq`, with these messages of ours. */
const thread = (seq: number, ...clientMessageIds: string[]) =>
  fromSnapshot(
    snapshot({
      seq,
      messages: clientMessageIds.map((id, index) =>
        message(`m${index}`, index + 1, { clientMessageId: id }),
      ),
    }),
  );

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe("Outbox", () => {
  it("remembers a message without an answer when the page is closed", () => {
    post.mockReturnValue(new Promise(() => {}));
    void new Outbox().send("th_1", request("c1"));

    const reopened = new Outbox();
    expect(reopened.list("th_2")).toEqual([]);
    expect(reopened.list("th_1")).toEqual([
      {
        request: request("c1"),
        problem: "This message may not have arrived.",
      },
    ]);
    reopened.settle("th_1", thread(5, "c1"));
    expect(reopened.list("th_1")).toEqual([]);
    expect(new Outbox().list("th_1")).toEqual([]);
  });

  it("remembers why a message was not sent, until it is sent or discarded", async () => {
    post.mockRejectedValue(new Error("The disk is full."));
    const first = new Outbox();
    await first.send("th_1", request("c1"));
    await first.send("th_1", request("c2"));

    const reopened = new Outbox();
    expect(reopened.list("th_1")).toEqual([
      { request: request("c1"), problem: "Not sent. The disk is full." },
      { request: request("c2"), problem: "Not sent. The disk is full." },
    ]);
    reopened.discard("th_1", "c1");
    post.mockResolvedValue({ message: message("m1", 8) });
    await reopened.send("th_1", request("c2"));
    expect(reopened.list("th_1")).toEqual([{ request: request("c2"), seq: 8 }]);
    expect(new Outbox().list("th_1")).toEqual([]);
  });

  it("remembers pictures, or that there was no room for them", async () => {
    post.mockRejectedValue(new Error("The connection was lost."));
    const withPicture = { ...request("c1"), images: [uploaded("a")] };
    await new Outbox().send("th_1", withPicture);
    expect(new Outbox().list("th_1")).toEqual([
      { request: withPicture, problem: "Not sent. The connection was lost." },
    ]);

    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (value.length > 1_000) throw new Error("The quota has been exceeded.");
      setItem.call(this, key, value);
    });
    const big = { ...request("c2"), images: [uploaded("b".repeat(1_000))] };
    const outbox = new Outbox();
    await outbox.send("th_1", big);
    // As long as the page is open, nothing is missing.
    expect(outbox.list("th_1").at(-1)).toEqual({
      request: big,
      problem: "Not sent. The connection was lost.",
    });
    expect(new Outbox().list("th_1").at(-1)).toEqual({
      request: request("c2"),
      problem:
        "Not sent. The connection was lost. Your browser had no room to keep its pictures.",
      lostImages: true,
    });
  });

  it("forgets what was meant for a deleted thread", async () => {
    post.mockRejectedValue(new Error("The connection was lost."));
    const outbox = new Outbox();
    await outbox.send("th_1", request("c1"));
    await outbox.send("th_2", request("c2"));
    // It is not open here.
    new Outbox().clear("th_1");
    expect(new Outbox().list("th_1")).toEqual([]);
    expect(new Outbox().list("th_2")).toHaveLength(1);
  });

  it("does not touch what another tab remembers", async () => {
    const first = new Outbox();
    const second = new Outbox();
    expect([first.list("th_1"), second.list("th_1")]).toEqual([[], []]);
    post.mockRejectedValue(new Error("The disk is full."));
    await first.send("th_1", request("c2"));
    await second.send("th_1", request("c1"));
    await second.send("th_1", request("c3"));
    const remembered = () =>
      new Outbox().list("th_1").map((entry) => entry.request.clientMessageId);
    expect(remembered()).toEqual(["c2", "c1", "c3"]);

    first.discard("th_1", "c2");
    post.mockResolvedValue({ message: message("m1", 8) });
    await second.send("th_1", request("c1"));
    expect(remembered()).toEqual(["c3"]);
  });

  it("shows a stored message until the thread has come that far", async () => {
    post.mockResolvedValue({ message: message("m1", 8) });
    const outbox = new Outbox();
    await outbox.send("th_1", request("c1"));

    outbox.settle("th_1", thread(7));
    expect(outbox.list("th_1")).toHaveLength(1);
    outbox.settle("th_1", thread(8));
    expect(outbox.list("th_1")).toEqual([]);
  });

  it("does not bring a message back that the thread has shown before the answer", async () => {
    let answer!: () => void;
    post.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ message: message("m1", 8) });
      }),
    );
    const outbox = new Outbox();
    const sent = outbox.send("th_1", request("c1"));
    outbox.settle("th_1", thread(8, "c1"));
    answer();
    await sent;
    expect(outbox.list("th_1")).toEqual([]);
  });

  it("tells the page about each change, and only then", async () => {
    post.mockResolvedValue({ message: message("m1", 8) });
    const outbox = new Outbox();
    const listener = vi.fn();
    const unsubscribe = outbox.subscribe(listener);
    const before = outbox.list("th_1");
    outbox.settle("th_1", thread(3));
    outbox.discard("th_1", "c9");
    expect(outbox.list("th_1")).toBe(before);
    expect(listener).not.toHaveBeenCalled();

    await outbox.send("th_1", request("c1"));
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    outbox.discard("th_1", "c1");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("works while the browser stores nothing", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("The quota has been exceeded.");
    });
    vi.spyOn(Storage.prototype, "getItem").mockReturnValue("{not JSON");
    post.mockRejectedValue(new Error("The connection was lost."));
    const outbox = new Outbox();
    await outbox.send("th_1", request("c1"));
    expect(outbox.list("th_1")).toHaveLength(1);
  });
});
