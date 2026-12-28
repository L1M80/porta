import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepSubscribed, stopPush } from "../api/push";
import { FakePush, KEYS, REFUSED } from "../test/push";

vi.mock("../basePath", () => ({ PORTA_BASE_PATH: "/porta/" }));

let push: FakePush;

beforeEach(() => {
  push = new FakePush();
  push.permission = "granted";
});

afterEach(() => push.remove());

describe("when the page starts", () => {
  it("does nothing while notifications are off", async () => {
    await keepSubscribed();
    expect(push.log).toEqual([]);
  });

  it("does nothing in a browser without them", async () => {
    push.remove();
    await keepSubscribed();
    expect(push.log).toEqual([]);
  });

  it("cleans up an old desktop subscription without registering again", async () => {
    push.subscribeFor(KEYS[0]);
    await stopPush();
    await stopPush();
    expect(push.subscription).toBeFalsy();
    expect(push.log).toEqual(["unsubscribe", "/api/push/unsubscribe"]);
  });

  it("tells the server about this browser again", async () => {
    const { endpoint } = push.subscribeFor(KEYS[0]);
    await keepSubscribed();
    expect(push.told).toEqual({
      endpoint,
      keys: { p256dh: "key", auth: "secret" },
      page: "http://localhost:3000/porta/",
    });
    expect(push.subscription?.endpoint).toBe(endpoint);
    expect(push.log).toEqual([
      "/api/push",
      "register /porta/push-worker.js",
      "/api/push/subscribe",
    ]);
  });

  it("subscribes again for a server with another key", async () => {
    push.subscribeFor(KEYS[1]);
    await keepSubscribed();
    expect(push.log.slice(2)).toEqual([
      "unsubscribe",
      "/api/push/unsubscribe",
      "subscribe",
      "/api/push/subscribe",
    ]);
    expect(push.told).toMatchObject({
      endpoint: push.subscription!.endpoint,
      isNew: true,
    });
  });

  it("subscribes again when the push service has dropped the old one", async () => {
    push.dropped = push.subscribeFor(KEYS[0]).endpoint;
    await keepSubscribed();
    expect(push.subscription?.endpoint).not.toBe(push.dropped);
    expect(push.told?.endpoint).toBe(push.subscription!.endpoint);
  });

  it.each([
    [
      "the browser needs a click for it",
      { failure: new Error("No gesture") },
      /^This browser could not reach its push service \(No gesture\)/,
    ],
    [
      "it does not work either",
      { answers: { "/api/push/subscribe": REFUSED } },
      /^The push service did not accept the notification\.$/,
    ],
  ])("is off when %s, and says so", async (_, trouble, reason) => {
    push.subscribeFor(KEYS[1]);
    Object.assign(push, trouble);
    expect(await keepSubscribed()).toBeUndefined();
    expect(push.subscription).toBeNull();
    expect(push.shown).toEqual([
      {
        title: "Notifications are off",
        body: expect.stringMatching(reason),
        tag: "porta:off",
        icon: "/porta/icons/icon-192.png",
        data: { url: "http://localhost:3000/porta/unknown/settings" },
      },
    ]);
  });

  it("does not insist when the human has taken the permission away", async () => {
    push.subscribeFor(KEYS[1]);
    push.permission = "default";
    push.failure = new Error("Permission denied");
    expect(await keepSubscribed()).toBeUndefined();
    expect(push.shown).toEqual([]);
  });

  it("does it once when the settings ask at the same time", async () => {
    push.subscribeFor(KEYS[1]);
    const [access] = await Promise.all([keepSubscribed(), keepSubscribed()]);
    expect(access?.publicKey).toBe(KEYS[0]);
    expect(push.log.filter((entry) => entry === "subscribe")).toHaveLength(1);

    push.log.length = 0;
    await keepSubscribed();
    expect(push.log).toContain("/api/push/subscribe");
  });

  it.each([
    ["Porta", { "/api/push": new TypeError("Failed to fetch") }],
    ["its push service", { "/api/push/subscribe": [503, { error: "" }] }],
  ])("stays on while %s cannot be reached", async (_, answers) => {
    push.subscribeFor(KEYS[0]);
    Object.assign(push, { answers });
    await expect(keepSubscribed()).rejects.toThrow();
    expect(push.subscription).not.toBeNull();
    expect(push.log).not.toContain("unsubscribe");
  });
});
