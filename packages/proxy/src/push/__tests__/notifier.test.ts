import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalRequest } from "../../contract/index.js";
import { FakeBrowser } from "../../testing/fake-browser.js";
import { FakePushService } from "../../testing/fake-push-service.js";
import { askedNotice, finishedNotice } from "../notices.js";
import { Notifier, type Notice } from "../notifier.js";
import { Presence } from "../presence.js";
import { PushStore } from "../push-store.js";

const NOTICE: Notice = {
  title: "Codex needs your answer",
  body: "pnpm test",
  tag: "porta:th_1:ap_1",
  path: "porta/th_1",
};

/** The pauses between the tries. */
const RETRY_MS = [20, 20];

const NO_NETWORK = new TypeError("fetch failed", {
  cause: { code: "ENOTFOUND" },
});

let folder: string;
let store: PushStore;
let presence: Presence;
let notifier: Notifier;
let pushes: FakePushService;
let phone: FakeBrowser;
let computer: FakeBrowser;
let log: string[];

beforeEach(async () => {
  log = [];
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...parts) => {
      log.push(parts.join(" "));
    });
  folder = mkdtempSync(join(tmpdir(), "porta-push-"));
  store = new PushStore(folder);
  presence = new Presence();
  notifier = new Notifier(store, presence, RETRY_MS);
  pushes = new FakePushService();
  phone = new FakeBrowser({
    endpoint: "https://web.push.apple.com/phone-secret",
    page: "https://porta.example/app/",
  });
  computer = new FakeBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

const known = () => store.list().map(({ endpoint }) => endpoint);

/** Both browsers are subscribed, and have read what they got for that. */
async function subscribeBoth(): Promise<void> {
  await notifier.subscribe(phone.subscription);
  await notifier.subscribe(computer.subscription);
  pushes.requests.length = 0;
}

describe("a browser that wants notifications", () => {
  it("gets a first one, which says so", async () => {
    await notifier.subscribe(phone.subscription);
    expect(pushes.shownBy(phone)).toEqual([
      {
        title: "Notifications are on",
        body: "Porta tells you here when an agent asks something or has finished.",
        tag: "porta:on",
        navigate: "https://porta.example/app/",
      },
    ]);
    expect(store.list()).toEqual([phone.subscription]);
  });

  it("changes nothing when it says so again", async () => {
    await subscribeBoth();
    await notifier.subscribe(structuredClone(phone.subscription));
    expect(pushes.requests).toEqual([]);
    expect(known()).toHaveLength(2);
  });

  it.each([400, 403, 404, 410, 413, 429, 500])(
    "is not remembered when its push service answers with %i",
    async (status) => {
      pushes.answers.set(phone.subscription.endpoint, status);
      await expect(
        notifier.subscribe(phone.subscription),
      ).rejects.toMatchObject({ status: 409, code: "push_refused" });
      expect(known()).toEqual([]);
    },
  );

  it("hears that Porta has no way to its push service", async () => {
    pushes.answers.set(phone.subscription.endpoint, NO_NETWORK);
    await expect(notifier.subscribe(phone.subscription)).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining("could not reach web.push.apple.com"),
    });
    expect(known()).toEqual([]);
  });

  it("gets nothing any more once it does not want them", async () => {
    await subscribeBoth();
    notifier.unsubscribe(phone.subscription.endpoint);
    await notifier.notify("th_1", NOTICE);
    expect(pushes.shownBy(phone)).toEqual([]);
    expect(pushes.shownBy(computer)).toHaveLength(1);
  });
});

describe("a notification", () => {
  it("leads every browser to the page in its own Porta", async () => {
    await subscribeBoth();
    await notifier.notify("th_1", NOTICE);
    const { title, body, tag } = NOTICE;
    expect(pushes.shownBy(phone)).toEqual([
      { title, body, tag, navigate: "https://porta.example/app/porta/th_1" },
    ]);
    expect(pushes.shownBy(computer)).toEqual([
      { title, body, tag, navigate: "https://porta.example/porta/th_1" },
    ]);
  });

  it("is sent the way that the push services ask for", async () => {
    await subscribeBoth();
    await notifier.notify("th_1", NOTICE);
    const [{ method, headers, body }] = pushes.requests;
    expect(method).toBe("POST");
    expect(Object.fromEntries(headers)).toEqual({
      authorization: expect.stringMatching(/^vapid t=[\w.-]+, k=[\w-]{87}$/),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: "86400",
      urgency: "high",
    });
    expect(headers.get("authorization")).toContain(notifier.publicKey);
    expect(body.toString("latin1")).not.toContain("Codex");
  });

  it.each([100, 500])(
    "is never too long to be sent, with a project name of %i characters",
    async (length) => {
      const page = `https://porta.example/${"a".repeat(477)}/`;
      const browser = new FakeBrowser({ page });
      await notifier.subscribe(browser.subscription);
      // Nothing takes up more room than these, in JSON and in an address.
      const text = "\u0001".repeat(500);
      const project = { name: "あ".repeat(length) };
      const chat = { id: randomUUID(), title: text, project };
      const request: ApprovalRequest = {
        id: text,
        kind: "tool",
        title: text,
        options: [],
      };
      await notifier.notify(chat.id, askedNotice(chat, text, request));
      await notifier.notify(chat.id, finishedNotice(chat, text, text));
      expect(pushes.shownBy(browser)).toHaveLength(3);
    },
  );

  it("leaves no trace as long as nobody wants any", async () => {
    expect(notifier.hasSubscribers()).toBe(false);
    await notifier.notify("th_1", NOTICE);
    expect(pushes.requests).toEqual([]);
    expect(readdirSync(folder)).toEqual([]);
    expect(log).toEqual([]);
  });

  it("is signed with the key that the file has now", async () => {
    await subscribeBoth();
    const before = notifier.publicKey;
    rmSync(join(folder, "push.json"));
    expect(notifier.publicKey).not.toBe(before);
    await notifier.subscribe(phone.subscription);
    expect(pushes.requests[0].headers.get("authorization")).toContain(
      notifier.publicKey,
    );
  });
});

/** These browsers have the conversation in front of somebody. */
const isAt = (conversationId: string, ...browsers: FakeBrowser[]) =>
  vi
    .spyOn(presence, "isAt")
    .mockImplementation(
      async (id, endpoint) =>
        id === conversationId &&
        browsers.some(({ subscription }) => subscription.endpoint === endpoint),
    );

describe("whom a notification goes to", () => {
  beforeEach(subscribeBoth);

  it("leaves out the browser that shows the conversation, and no other", async () => {
    isAt("th_1", computer);
    await notifier.notify("th_1", NOTICE);
    expect(pushes.shownBy(computer)).toEqual([]);
    expect(pushes.shownBy(phone)).toHaveLength(1);
  });

  it("does not leave out a browser that shows another conversation", async () => {
    isAt("th_2", computer);
    await notifier.notify("th_1", NOTICE);
    expect(pushes.shownBy(computer)).toHaveLength(1);
  });

  it.each([404, 410])("forgets a browser after %i", async (status) => {
    pushes.answers.set(phone.subscription.endpoint, status);
    await notifier.notify("th_1", NOTICE);
    expect(known()).toEqual([computer.subscription.endpoint]);
    expect(pushes.shownBy(computer)).toHaveLength(1);

    await notifier.notify("th_1", NOTICE);
    expect(pushes.shownBy(phone)).toHaveLength(1);
    expect(pushes.shownBy(computer)).toHaveLength(2);
  });

  it("goes on without a file that can be read", async () => {
    writeFileSync(join(folder, "push.json"), "{");
    expect(notifier.hasSubscribers()).toBe(false);
    await notifier.notify("th_1", NOTICE);
    expect(pushes.requests).toEqual([]);
    expect(log.join("\n")).toContain("[push] Porta cannot read");
  });

  it("goes on when it cannot forget a browser", async () => {
    vi.spyOn(store, "remove").mockImplementation(() => {
      throw new Error("The disk is full.");
    });
    pushes.answers.set(phone.subscription.endpoint, 410);
    await notifier.notify("th_1", NOTICE);
    expect(log).toContain("[push] The disk is full.");
  });
});

describe("a notification that does not get through", () => {
  beforeEach(subscribeBoth);

  /** The first try to reach the phone fails. This happens until the next one. */
  function failOnce(meanwhile: () => void): void {
    const answers = [NO_NETWORK];
    pushes.answers.set(phone.subscription.endpoint, () => {
      if (answers.length > 0) meanwhile();
      return answers.shift();
    });
  }

  it.each([
    ["the connection was gone", NO_NETWORK],
    ["nobody answered", new DOMException("Too long", "TimeoutError")],
    ["there were too many", 429],
    ["the push service had a problem", 503],
  ])("comes later when %s, and only where it is missing", async (_why, no) => {
    const answers = [no, no];
    pushes.answers.set(phone.subscription.endpoint, () => answers.shift());
    await notifier.notify("th_1", NOTICE);
    expect(pushes.shownBy(phone)).toHaveLength(3);
    expect(pushes.shownBy(computer)).toHaveLength(1);
  });

  it("is given up at last, but the browser stays known", async () => {
    pushes.answers.set(phone.subscription.endpoint, 503);
    await notifier.notify("th_1", NOTICE);
    expect(pushes.shownBy(phone)).toHaveLength(1 + RETRY_MS.length);

    pushes.answers.clear();
    await notifier.notify("th_1", NOTICE);
    expect(pushes.shownBy(phone)).toHaveLength(2 + RETRY_MS.length);
  });

  it.each([400, 403, 413])("is not repeated after %i", async (status) => {
    pushes.answers.set(phone.subscription.endpoint, status);
    await notifier.notify("th_1", NOTICE);
    expect(pushes.shownBy(phone)).toHaveLength(1);
    expect(known()).toHaveLength(2);
  });

  it("gives way to a newer one with the same tag", async () => {
    let later: Promise<void> | undefined;
    failOnce(() => {
      later = notifier.notify("th_1", { ...NOTICE, body: "pnpm build" });
    });
    await notifier.notify("th_1", NOTICE);
    await later;
    const texts = pushes.shownBy(phone).map(({ body }) => body);
    expect(texts).toEqual(["pnpm test", "pnpm build"]);
  });

  it("does not give way to one with another tag", async () => {
    let later: Promise<void> | undefined;
    failOnce(() => {
      later = notifier.notify("th_1", { ...NOTICE, tag: "porta:th_1:ap_2" });
    });
    await notifier.notify("th_1", NOTICE);
    await later;
    const tags = pushes.shownBy(phone).map(({ tag }) => tag);
    expect(tags).toEqual([NOTICE.tag, "porta:th_1:ap_2", NOTICE.tag]);
  });

  it("is not sent any more once it is no news", async () => {
    let isNews = true;
    failOnce(() => (isNews = false));
    await notifier.notify("th_1", NOTICE, async () => isNews);
    expect(pushes.shownBy(phone)).toHaveLength(1);
  });

  it("is not sent to somebody who has opened the conversation meanwhile", async () => {
    failOnce(() => isAt("th_1", phone));
    await notifier.notify("th_1", NOTICE);
    expect(pushes.shownBy(phone)).toHaveLength(1);
  });

  it("is not sent to a browser that does not want any more", async () => {
    failOnce(() => notifier.unsubscribe(phone.subscription.endpoint));
    await notifier.notify("th_1", NOTICE);
    expect(pushes.shownBy(phone)).toHaveLength(1);
  });
});

describe("the log", () => {
  beforeEach(subscribeBoth);

  it("says how many browsers got it, and why another one did not", async () => {
    const third = new FakeBrowser({
      endpoint: "https://updates.push.services.mozilla.com/wpush/v2/third",
    });
    store.add(third.subscription);
    isAt("th_1", computer);
    const reason = '{"reason":"VapidPkHashMismatch"}';
    pushes.answers.set(phone.subscription.endpoint, { status: 400, reason });
    await notifier.notify("th_1", NOTICE);
    expect(log).toEqual([
      '[push] web.push.apple.com answered with 400: {"reason":"VapidPkHashMismatch"}',
      "[push] porta:th_1:ap_1: sent to 1 of 3 browsers, 1 had it in front",
    ]);
  });

  it("never holds an address or a key", async () => {
    const { endpoint } = new FakeBrowser({
      endpoint: `https://web.push.apple.com/${"QGuQyavXutnMH-3_".repeat(8)}`,
    }).subscription;
    store.add({ ...phone.subscription, endpoint });
    const reason = `No app at ${endpoint} takes k=${notifier.publicKey}.\n`;
    pushes.answers.set(endpoint, { status: 410, reason });
    pushes.answers.set(
      computer.subscription.endpoint,
      new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }),
    );
    await notifier.notify("th_1", NOTICE);
    expect(log.slice(0, 2).sort()).toEqual([
      "[push] could not send anything to fcm.googleapis.com: ECONNRESET",
      "[push] web.push.apple.com answered with 410: No app at … takes …",
    ]);
  });
});
