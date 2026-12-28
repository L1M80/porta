import { beforeEach, describe, expect, it, vi } from "vitest";
import { Outbox, type OutgoingRequest } from "../api/outbox";
import { uploaded } from "../test/images";

/** Hands over a message. What comes back is its place in the chat. */
const deliver =
  vi.fn<(chatId: string, request: OutgoingRequest) => Promise<number>>();
/** The outbox after the page was opened, or opened again. */
const open = () => new Outbox(deliver);
const request = (id: string): OutgoingRequest => ({
  clientMessageId: id,
  text: `Text of ${id}`,
});

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe("Outbox", () => {
  it("remembers a message without an answer when the page is closed", () => {
    deliver.mockReturnValue(new Promise(() => {}));
    void open().send("th_1", request("c1"));

    const reopened = open();
    expect(reopened.list("th_2")).toEqual([]);
    expect(reopened.list("th_1")).toEqual([
      {
        request: request("c1"),
        problem: "This message may not have arrived.",
      },
    ]);
    reopened.settle("th_1", (sent) => sent.request.clientMessageId === "c1");
    expect(reopened.list("th_1")).toEqual([]);
    expect(open().list("th_1")).toEqual([]);
  });

  it("remembers why a message was not sent, until it is sent or discarded", async () => {
    deliver.mockRejectedValue(new Error("The disk is full."));
    const first = open();
    expect(await first.send("th_1", request("c1"))).toBeUndefined();
    await first.send("th_1", request("c2"));

    const reopened = open();
    expect(reopened.list("th_1")).toEqual([
      { request: request("c1"), problem: "Failed to send: The disk is full." },
      { request: request("c2"), problem: "Failed to send: The disk is full." },
    ]);
    reopened.discard("th_1", "c1");
    deliver.mockResolvedValue(8);
    expect(await reopened.send("th_1", request("c2"))).toBe(8);
    expect(reopened.list("th_1")).toEqual([
      { request: request("c2"), accepted: 8 },
    ]);
    expect(open().list("th_1")).toEqual([]);
  });

  it("remembers pictures, or that there was no room for them", async () => {
    deliver.mockRejectedValue(new Error("The connection was lost."));
    const withPicture = { ...request("c1"), images: [uploaded("a")] };
    await open().send("th_1", withPicture);
    expect(open().list("th_1")).toEqual([
      {
        request: withPicture,
        problem: "Failed to send: The connection was lost.",
      },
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
    const outbox = open();
    await outbox.send("th_1", big);
    // As long as the page is open, nothing is missing.
    expect(outbox.list("th_1").at(-1)).toEqual({
      request: big,
      problem: "Failed to send: The connection was lost.",
    });
    expect(open().list("th_1").at(-1)).toEqual({
      request: request("c2"),
      problem:
        "Failed to send: The connection was lost. Your browser had no room to keep its pictures.",
      lostImages: true,
    });
  });

  it("forgets what was meant for a deleted chat", async () => {
    deliver.mockRejectedValue(new Error("The connection was lost."));
    const outbox = open();
    await outbox.send("th_1", request("c1"));
    await outbox.send("th_2", request("c2"));
    // It is not open here.
    open().clear("th_1");
    expect(open().list("th_1")).toEqual([]);
    expect(open().list("th_2")).toHaveLength(1);
  });

  it("does not touch what another tab remembers", async () => {
    const first = open();
    const second = open();
    expect([first.list("th_1"), second.list("th_1")]).toEqual([[], []]);
    deliver.mockRejectedValue(new Error("The disk is full."));
    await first.send("th_1", request("c2"));
    await second.send("th_1", request("c1"));
    await second.send("th_1", request("c3"));
    const remembered = () =>
      open()
        .list("th_1")
        .map((entry) => entry.request.clientMessageId);
    expect(remembered()).toEqual(["c2", "c1", "c3"]);

    first.discard("th_1", "c2");
    deliver.mockResolvedValue(8);
    await second.send("th_1", request("c1"));
    expect(remembered()).toEqual(["c3"]);
  });

  it("does not bring a message back that the chat has shown before the answer", async () => {
    let answer!: (place: number) => void;
    deliver.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const outbox = open();
    const sent = outbox.send("th_1", request("c1"));
    outbox.settle("th_1", () => true);
    answer(8);
    await sent;
    expect(outbox.list("th_1")).toEqual([]);
  });

  it("tells the page about each change, and only then", async () => {
    deliver.mockResolvedValue(8);
    const outbox = open();
    const listener = vi.fn();
    const unsubscribe = outbox.subscribe(listener);
    const before = outbox.list("th_1");
    outbox.settle("th_1", () => true);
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
    deliver.mockRejectedValue(new Error("The connection was lost."));
    const outbox = open();
    await outbox.send("th_1", request("c1"));
    expect(outbox.list("th_1")).toHaveLength(1);
  });
});
