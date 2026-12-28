import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { TranscriptItem } from "../src/contract";
import { AppHarness } from "./fixtures/appHarness";
import { shiftWhileOlderLoad } from "./fixtures/readingPlace";

const message = (index: number): TranscriptItem => ({
  kind: index % 2 ? "agent_message" : "user_message",
  text: `Message ${index}\n\n${"More text. ".repeat(index % 7)}`,
});

describe("web e2e", () => {
  let harness: AppHarness | undefined;
  let page: Awaited<ReturnType<AppHarness["newPage"]>> | null = null;

  beforeAll(async () => {
    harness = await AppHarness.start();
  });

  afterAll(async () => {
    await harness?.stop();
  });

  beforeEach(async () => {
    harness!.api.reset();
    page = await harness!.newPage();
  });

  afterEach(async () => {
    await page?.close();
    page = null;
  });

  it("redirects root to the first workspace and shows the new chat state", async () => {
    const app = harness!;

    await page!.navigate(app.url("/"));
    await page!.waitForPath("/porta");
    await page!.waitForText("Start a conversation");
    await page!.waitFor(
      `Boolean(document.querySelector('button[title="Select workspace"]'))`,
      { timeoutMs: 10_000, description: "workspace selector to appear" },
    );

    expect(await page!.path()).toBe("/porta");
    expect(await page!.exists('button[title="Select workspace"]')).toBe(true);
    expect(await page!.bodyText()).toContain("New Chat");
    expect(
      await page!.evaluate(`getComputedStyle(document.querySelector(".app-layout")).display`),
    ).toBe("flex");
  });

  it("creates a conversation and renders the mocked assistant reply", async () => {
    const prompt = "Please summarize the README";
    const app = harness!;

    await page!.navigate(app.url("/"));
    await page!.waitForPath("/porta");
    await page!.waitFor(
      `(() => {
        const input = document.querySelector(".chat-input");
        return input instanceof HTMLTextAreaElement && !input.disabled;
      })()`,
      { timeoutMs: 10_000, description: "chat input to become interactive" },
    );

    await page!.fill(".chat-input", prompt);
    await page!.waitFor(
      `(() => {
        const button = document.querySelector(".chat-send-btn");
        return button instanceof HTMLButtonElement && !button.disabled;
      })()`,
      { timeoutMs: 5_000, description: "send button to enable" },
    );
    await page!.click(".chat-send-btn");

    await page!.waitForPath("/porta/conv-1");
    await page!.waitForText(prompt);
    await page!.waitForText(`Mock response for: ${prompt}`);
    await page!.waitForText("Implementation plan");

    expect(await page!.count(".message.user")).toBe(1);
    expect(await page!.count(".message.assistant")).toBe(1);
    expect(await page!.count(".implementation-plan-block")).toBe(1);

    await page!.click(".implementation-plan-header");
    await page!.waitFor(
      `Boolean(document.querySelector(".implementation-plan-block[open]"))`,
      { timeoutMs: 5_000, description: "implementation plan to expand" },
    );
    expect(await page!.bodyText()).toContain("Inspecting mock conversation state.");
  });

  it("keeps a message that fails while something else is open", async () => {
    const app = harness!;
    app.api.createConversation("conv-other", { summary: "Another chat" });
    await page!.navigate(app.url("/porta"));
    await page!.waitForText("Another chat");
    // The line breaks after a while.
    await page!.evaluate(`{
      const { fetch } = window;
      window.fetch = (url, options) =>
        options?.method === "POST"
          ? new Promise((_, reject) => {
              window.breakLine = () => reject(new Error("offline"));
            })
          : fetch(url, options);
    }`);
    await page!.fill(".chat-input", "Do not lose me");
    await page!.waitFor(
      `Boolean(document.querySelector(".chat-send-btn:not(:disabled)"))`,
      { description: "send button to enable" },
    );
    await page!.click(".chat-send-btn");
    await page!.waitForText("Do not lose me");

    const [newChat, settings] = ["first", "last"].map(
      (place) => `.sidebar-action-btn:${place}-of-type`,
    );
    /** The address changes at once, but the page only when it is ready. */
    const open = async (button: string, title: string, place: string) => {
      await page!.click(button);
      await page!.waitFor(
        `document.querySelector(${JSON.stringify(place)})?.textContent === ${JSON.stringify(title)}`,
        { timeoutMs: 10_000, description: `page ${title}` },
      );
    };
    await open(settings, "Settings", ".settings-title");
    await page!.evaluate("window.breakLine()");
    await open(".sidebar-item", "Another chat", ".main-header-title");
    await open(newChat, "New Chat", ".main-header-title");
    await page!.waitForText("Failed to send: offline");
    expect(await page!.bodyText()).toContain("Do not lose me");

    // It stays until somebody has decided about it, also after a reload.
    await page!.navigate(app.url("/porta"));
    await page!.waitForText("Do not lose me");
    await page!.clickText("button", "Edit");
    await page!.waitFor(
      `document.querySelector(".chat-input").value === "Do not lose me"`,
      { description: "the message in the composer" },
    );
    expect(await page!.bodyText()).not.toContain("Failed to send");
  });

  it("lets a finger open the list, and delete a chat there", async () => {
    const app = harness!;
    app.api.createConversation("conv-old", { summary: "An old chat" });
    await page!.becomePhone();
    await page!.navigate(app.url("/porta/conv-old"));
    await page!.waitForText("No messages yet");

    await page!.tap(".mobile-menu-btn");
    await page!.tap(".sidebar-item-menu-btn");
    // A tap next to the menu shuts it, and does nothing else.
    await page!.waitFor(`Boolean(document.querySelector(".context-menu"))`);
    await page!.tap(".sidebar-header");
    await page!.waitFor(`!document.querySelector(".context-menu")`);
    await delay(200);
    expect(await page!.path()).toBe("/porta/conv-old");

    await page!.tap(".sidebar-item-menu-btn");
    await page!.tap(".context-menu-item");
    await page!.waitForPath("/porta");
    await page!.waitFor(`!document.querySelector(".sidebar-item")`, {
      description: "the chat to be gone",
    });
  });

  const TASK: TranscriptItem = { kind: "user_message", text: "Run the tests" };

  const WAITING_COMMAND: TranscriptItem = {
    kind: "command",
    status: "waiting",
    command: "pnpm test",
    approval: {
      id: "command-1",
      kind: "command",
      title: "Run this command?",
      subject: "pnpm test",
      options: [
        { id: "deny", intent: "deny", label: "Reject" },
        { id: "allow", intent: "allow", label: "Approve" },
      ],
    },
  };

  it("sends the answer to a request and shows what follows", async () => {
    const app = harness!;
    app.api.createConversation("conv-approval", {
      items: [TASK, WAITING_COMMAND],
    });

    await page!.navigate(app.url("/porta/conv-approval"));
    await page!.waitForText("Waiting for approval");
    await page!.clickText(".approve-btn", "Approve");
    await page!.waitFor(
      `document.querySelector(".command-card:not(.cmd-wait)")?.innerText.trim() === "pnpm test"`,
      { timeoutMs: 5_000, description: "the command to finish" },
    );

    expect(app.api.answers).toEqual([
      { approvalId: "command-1", response: { optionId: "allow" } },
    ]);
    expect(await page!.exists(".approve-btn")).toBe(false);
  });

  it("closes a request that somebody else has answered", async () => {
    const app = harness!;
    app.api.createConversation("conv-answered", {
      items: [TASK, WAITING_COMMAND],
    });

    await page!.navigate(app.url("/porta/conv-answered"));
    await page!.waitForText("Waiting for approval");
    app.api.setConversationItems("conv-answered", [
      TASK,
      { kind: "command", status: "canceled", command: "pnpm test" },
    ]);
    await page!.clickText(".approve-btn", "Approve");
    await page!.waitForText("Canceled");

    expect(app.api.answers).toEqual([]);
    expect(await page!.exists(".approve-btn")).toBe(false);
  });

  it("keeps a card in its place that opens at the end", async () => {
    const app = harness!;
    const plan = Array.from({ length: 80 }, (_, i) => `${i + 1}. Do it`);
    const items: TranscriptItem[] = [
      ...Array.from({ length: 24 }, (_, index) => message(index)),
      { kind: "agent_message", text: "My plan", reasoning: plan.join("\n") },
    ];
    app.api.createConversation("conv-plan", { items });
    const HEADER = ".implementation-plan-header";
    const placeOf = (selector: string) =>
      page!.evaluate<number>(
        `[...document.querySelectorAll("${selector}")].at(-1).getBoundingClientRect().top`,
      );

    await page!.navigate(app.url("/porta/conv-plan"));
    await page!.waitForText("My plan");
    const place = await placeOf(HEADER);
    await page!.click(HEADER);
    await page!.waitFor(
      `Boolean(document.querySelector(".implementation-plan-block[open]"))`,
      { description: "the plan to open" },
    );
    await delay(200);
    expect(Math.abs((await placeOf(HEADER)) - place)).toBeLessThan(2);

    // Closed again, it is at the end, where the chat follows new messages.
    await page!.click(HEADER);
    await delay(200);
    app.api.setConversationItems("conv-plan", [
      ...items,
      ...Array.from({ length: 24 }, (_, index) => message(index + 24)),
    ]);
    await page!.evaluate(`window.dispatchEvent(new Event("focus"))`);
    await page!.waitForText("Message 47");
    expect(await placeOf(".message")).toBeLessThan(
      await page!.evaluate<number>("innerHeight"),
    );
  });

  it("keeps the end in sight while the composer takes more room", async () => {
    const app = harness!;
    app.api.createConversation("conv-end", {
      items: Array.from({ length: 40 }, (_, index) => message(index)),
    });
    const area = `document.querySelector(".chat-area")`;
    const height = () => page!.evaluate<number>(`${area}.clientHeight`);

    await page!.navigate(app.url("/porta/conv-end"));
    await page!.waitForText("Message 39");
    const before = await height();
    await page!.fill(".chat-input", "One\nTwo\nThree\nFour");
    await page!.waitFor(`${area}.clientHeight < ${before}`);
    await page!.waitFor(
      `${area}.scrollHeight - ${area}.scrollTop - ${area}.clientHeight < 2`,
      { description: "the end of the chat" },
    );
  });

  it("looks for older messages while the last items show nothing", async () => {
    const app = harness!;
    app.api.createConversation("conv-hidden", {
      items: [
        message(0),
        ...Array.from({ length: 250 }, () => ({ kind: "hidden" as const })),
      ],
    });

    await page!.navigate(app.url("/porta/conv-hidden"));
    await page!.waitForText("Message 0");
  });

  // Chrome holds the place itself unless a page turns that off. Safari never does.
  it.each(["auto", "none"])(
    "keeps the reader's place while older messages load (overflow-anchor: %s)",
    async (anchor) => {
      const app = harness!;
      app.api.createConversation("conv-long", {
        items: Array.from({ length: 200 }, (_, index) => message(index)),
      });

      await page!.navigate(app.url("/porta/conv-long"));
      await page!.waitForText("Message 199");
      await page!.evaluate(
        `document.querySelector(".chat-area").style.overflowAnchor = "${anchor}"`,
      );
      expect(await shiftWhileOlderLoad(page!)).toBeLessThan(2);
    },
  );

  it("asks to update an older server in place of the conversation", async () => {
    const app = harness!;
    app.api.createConversation("conv-old", {
      items: [{ kind: "user_message", text: "Hello" }],
    });
    app.api.servesItems = false;

    await page!.navigate(app.url("/porta/conv-old"));
    await page!.waitForText(
      "Your Porta server is older than this app. Update the server, then reload this page.",
    );

    expect(await page!.exists(".chat-area .loading-spinner")).toBe(false);
  });
});
