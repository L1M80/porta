/** Switching notifications on and off, as a browser does it. */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conflict } from "../../hub/errors.js";
import type { ThreadHub } from "../../hub/thread-hub.js";
import { Notifier } from "../../push/notifier.js";
import { Presence } from "../../push/presence.js";
import { PushStore } from "../../push/push-store.js";
import { FakeBrowser } from "../../testing/fake-browser.js";
import { FakePushService } from "../../testing/fake-push-service.js";
import { pushRoutes } from "../push.js";

let folder: string;
let store: PushStore;
let pushes: FakePushService;
let phone: FakeBrowser;
/** Throws while another server has the data folder. */
let assertAvailable: () => void;
const onFirst = vi.fn();

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  folder = mkdtempSync(join(tmpdir(), "porta-push-"));
  store = new PushStore(folder);
  pushes = new FakePushService();
  phone = new FakeBrowser();
  assertAvailable = () => {};
  onFirst.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

async function call(method: string, path = "", body?: unknown) {
  const hub = { assertAvailable: () => assertAvailable() } as ThreadHub;
  const notifier = new Notifier(store, new Presence());
  const app = pushRoutes(notifier, hub, onFirst);
  const response = await app.request(`/${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

const known = () => store.list().map(({ endpoint }) => endpoint);

describe("/api/push", () => {
  it("tells the key for which a browser subscribes, always the same", async () => {
    const { status, body } = await call("GET");
    expect(status).toBe(200);
    expect(body).toEqual({ publicKey: expect.stringMatching(/^B[\w-]{86}$/) });
    expect(await call("GET")).toEqual({ status, body });
  });

  it("switches notifications on and off for one browser", async () => {
    const computer = new FakeBrowser();
    for (const { subscription } of [phone, computer, phone])
      expect(await call("POST", "subscribe", subscription)).toEqual({
        status: 200,
        body: { ok: true },
      });
    expect(pushes.shownBy(phone)).toMatchObject([
      { title: "Notifications are on" },
    ]);
    expect(known()).toHaveLength(2);

    const { endpoint } = phone.subscription;
    for (let times = 0; times < 2; times++)
      expect(await call("POST", "unsubscribe", { endpoint })).toEqual({
        status: 200,
        body: { ok: true },
      });
    expect(known()).toEqual([computer.subscription.endpoint]);
  });

  it("tells the server when somebody wants them and nobody did before", async () => {
    const { subscription } = phone;
    pushes.answers.set(subscription.endpoint, 403);
    await call("POST", "subscribe", subscription);
    expect(onFirst).not.toHaveBeenCalled();
    pushes.answers.clear();
    for (const one of [subscription, new FakeBrowser().subscription])
      await call("POST", "subscribe", one);
    expect(onFirst).toHaveBeenCalledOnce();
  });

  it("sends nothing to an address that is no push service", async () => {
    for (const endpoint of [
      "https://127.0.0.1:4170/api/threads",
      "http://web.push.apple.com/a",
      undefined,
    ]) {
      const subscription = { ...phone.subscription, endpoint };
      expect(await call("POST", "subscribe", subscription)).toEqual({
        status: 400,
        body: {
          code: "invalid",
          error: "endpoint must be an address of a known push service.",
        },
      });
    }
    expect((await call("POST", "unsubscribe", {})).status).toBe(400);
    expect(pushes.requests).toEqual([]);
    expect(known()).toEqual([]);
  });

  it("says why it cannot reach a browser", async () => {
    pushes.answers.set(phone.subscription.endpoint, 403);
    expect(await call("POST", "subscribe", phone.subscription)).toEqual({
      status: 409,
      body: {
        code: "push_refused",
        error:
          "The push service of this browser did not accept the notification. Try again.",
      },
    });
    pushes.answers.set(phone.subscription.endpoint, new TypeError("failed"));
    expect(await call("POST", "subscribe", phone.subscription)).toMatchObject({
      status: 503,
      body: { code: "push_unreachable" },
    });
  });

  it("does nothing while another server has the data folder", async () => {
    assertAvailable = () => {
      throw conflict("threads_unavailable", "Another server is using it.");
    };
    const { endpoint } = phone.subscription;
    for (const [method, path, body] of [
      ["GET", ""],
      ["POST", "subscribe", phone.subscription],
      ["POST", "unsubscribe", { endpoint }],
    ] as const)
      expect(await call(method, path, body)).toMatchObject({
        status: 409,
        body: { error: "Another server is using it." },
      });
    expect(pushes.requests).toEqual([]);
  });

  it("says what to do about a file that it cannot read", async () => {
    writeFileSync(join(folder, "push.json"), "{");
    for (const answer of [
      await call("GET"),
      await call("POST", "subscribe", phone.subscription),
    ])
      expect(answer).toEqual({
        status: 503,
        body: {
          code: "not_saved",
          error: expect.stringContaining("Repair the file, or delete it"),
        },
      });
    expect(pushes.requests).toEqual([]);
  });

  it("refuses a request that is too large", async () => {
    const subscription = { ...phone.subscription, more: "x".repeat(2_000_000) };
    expect((await call("POST", "subscribe", subscription)).status).toBe(413);
  });
});
