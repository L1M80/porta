/**
 * Notifications on a phone, which the server sends. Here, the messages come
 * from the DevTools, and the browser never subscribes at a real push service.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppHarness } from "./fixtures/appHarness";

type Page = Awaited<ReturnType<AppHarness["newPage"]>>;

const SWITCH = 'input[aria-label="Browser Notifications"]';
const ENDPOINT = "https://web.push.apple.com/browser-1";

/** Keeps the subscription in the browser, as a push service would. */
const PUSH_SERVICE = `(() => {
  const json = {
    endpoint: "${ENDPOINT}",
    keys: { p256dh: "key", auth: "secret" },
  };
  const find = () => {
    const key = localStorage.getItem("test:subscribed-for");
    const base64 = key?.replaceAll("-", "+").replaceAll("_", "/");
    return key && {
      ...json,
      options: {
        applicationServerKey: Uint8Array.from(atob(base64), (char) =>
          char.charCodeAt(0),
        ).buffer,
      },
      toJSON: () => json,
      unsubscribe: async () => localStorage.removeItem("test:subscribed-for"),
    };
  };
  PushManager.prototype.getSubscription = async () => find();
  PushManager.prototype.subscribe = async ({ applicationServerKey }) => {
    localStorage.setItem("test:subscribed-for", applicationServerKey);
    return find();
  };
})()`;

let harness: AppHarness;
let page: Page;

beforeAll(async () => {
  harness = await AppHarness.start();
  page = await harness.newPage();
  await page.becomePhone();
  await page.prepare(PUSH_SERVICE);
  await page.grantPermissions(["notifications"], harness.url("/"));
});

afterAll(async () => {
  await harness?.stop();
});

beforeEach(() => harness.api.reset());

const status = () =>
  page.evaluate<string>(
    `document.querySelector(".settings-permission-status")?.textContent`,
  );
const shown = () =>
  page.evaluate<object[]>(
    `navigator.serviceWorker.ready
      .then((worker) => worker.getNotifications())
      .then((all) => all.map(({ title, body }) => ({ title, body })))`,
  );

describe("notifications on a phone", () => {
  it("are switched on and off in the settings", async () => {
    await page.navigate(harness.url("/porta/settings"));
    await page.waitFor(
      `document.querySelector('${SWITCH}')?.disabled === false`,
    );
    expect(await status()).toBe("Off");
    await page.click(SWITCH);
    await expect.poll(status).toBe("On");
    const subscriber = {
      endpoint: ENDPOINT,
      keys: { p256dh: "key", auth: "secret" },
      page: harness.url("/"),
    };
    expect(harness.api.subscribers).toEqual([{ ...subscriber, isNew: true }]);

    // The server may have lost it. The next visit tells it again.
    harness.api.subscribers = [];
    await page.navigate(harness.url("/porta/settings"));
    await expect.poll(status).toBe("On");
    expect(harness.api.subscribers).toContainEqual(subscriber);

    await page.click(SWITCH);
    await expect.poll(status).toBe("Off");
  });

  it("retire a previous subscription when the same browser opens as a desktop", async () => {
    await page.navigate(harness.url("/porta/settings"));
    await page.waitFor(
      `document.querySelector('${SWITCH}')?.disabled === false`,
    );
    await page.click(SWITCH);
    await expect.poll(status).toBe("On");
    expect(harness.api.subscribers).toHaveLength(1);
    const desktop = await harness.newPage();
    try {
      await desktop.prepare(PUSH_SERVICE);
      await desktop.navigate(harness.url("/porta/settings"));
      await expect.poll(() => harness.api.subscribers).toEqual([]);
      expect(
        await desktop.evaluate('localStorage.getItem("test:subscribed-for")'),
      ).toBeNull();
    } finally {
      await desktop.close();
    }
  });

  it("show what the server sends, and lead to its page", async () => {
    harness.api.createConversation("conv-1", {
      summary: "Tests",
      items: [{ kind: "agent_message", text: "All tests pass." }],
    });
    await page.navigate(harness.url("/porta/settings"));
    await page.evaluate("window.hasStayed = true");
    const notification = {
      title: "Porta job finished",
      body: "All tests pass.",
      tag: "porta:conv-1:run-finished",
      navigate: harness.url("/porta/conv-1"),
    };
    await page.deliverPush({ web_push: 8030, notification });
    expect(await shown()).toEqual([
      { title: "Porta job finished", body: "All tests pass." },
    ]);

    const worker = await page.serviceWorker();
    await worker.evaluate(`(async () => {
      const [notification] = await registration.getNotifications();
      const click = new NotificationEvent("notificationclick", { notification });
      // Only a real click gives more time, and may bring a window to the front.
      click.waitUntil = (work) => work.catch(() => {});
      dispatchEvent(click);
    })()`);
    await page.waitForPath("/porta/conv-1");
    await page.waitForText("All tests pass.");
    expect(await page.evaluate("window.hasStayed")).toBe(true);
    await expect.poll(shown).toEqual([]);
  });
});
