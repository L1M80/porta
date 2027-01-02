import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { TranscriptItem } from "../src/contract";
import { AppHarness } from "./fixtures/appHarness";
import { shiftWhileOlderLoad } from "./fixtures/readingPlace";

const textOf = (index: number, sentences = index % 7) =>
  `Message ${index}\n\n${"More text. ".repeat(sentences)}`;
const message = (index: number, sentences?: number): TranscriptItem => ({
  kind: index % 2 ? "agent_message" : "user_message",
  text: textOf(index, sentences),
});
const command = (name: string, exitCode = 0): TranscriptItem => ({
  kind: "command",
  status: "done",
  command: name,
  exitCode,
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

  /** Opens the steps of the first turn that has any, above the chat. */
  async function openWork() {
    await page!.resize(1000);
    await page!.waitFor(`Boolean(document.querySelector(".turn-line"))`);
    await page!.click(".turn-line");
    await page!.waitFor(
      `document.querySelector(".work-drawer .work-panel")?.getAnimations().length === 0`,
      { description: "the work to slide in" },
    );
  }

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
    await page!.waitForText("1 step");

    expect(await page!.count(".message.user")).toBe(1);
    expect(await page!.count(".message.assistant")).toBe(1);
    expect(await page!.count(".implementation-plan-block")).toBe(0);

    await openWork();
    await page!.waitForText("Implementation plan");
    expect(await page!.count(".implementation-plan-block")).toBe(1);
    await page!.click(".implementation-plan-header");
    await page!.waitFor(
      `Boolean(document.querySelector(".implementation-plan-block[open]"))`,
      { timeoutMs: 5_000, description: "implementation plan to expand" },
    );
    expect(await page!.bodyText()).toContain("Inspecting mock conversation state.");
  });

  it("typesets both sides of a chat and scrolls long equations inside the bubble", async () => {
    const app = harness!;
    app.api.createConversation("conv-math", {
      items: [
        { kind: "user_message", text: "確率は$p(R_i,P)$ですか？" },
        { kind: "agent_message", text: "$$\n" + "x_i + ".repeat(45) + "1\n$$" },
      ],
    });
    await page!.resize(375);
    await page!.navigate(app.url("/porta/conv-math"));
    await page!.waitFor('document.querySelectorAll(".message math").length === 2');
    await page!.waitFor('document.fonts.status === "loaded"');
    expect(await page!.count(".message.user .katex")).toBe(1);
    expect(await page!.count(".message.assistant .katex-display")).toBe(1);
    expect(
      await page!.evaluate(`(() => {
        const inline = document.querySelector('[data-math="inline"]');
        const formula = document.querySelector('[data-math="display"]');
        const bubble = formula.closest(".message-body");
        return inline.scrollWidth <= inline.clientWidth && inline.scrollHeight <= inline.clientHeight &&
          formula.scrollWidth > formula.clientWidth &&
          bubble.scrollWidth <= bubble.clientWidth && bubble.getBoundingClientRect().right <= innerWidth;
      })()`),
    ).toBe(true);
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

  // The keyboard covers the end of the screen, and moves the page up. Safari then
  // measures from the top of the screen, and Chrome from where the page began.
  // There is no keyboard here, so the page is told what each of them would say.
  it.each(["Safari", "Chrome"])(
    "shows every option above the keyboard of a phone, as in %s",
    async (browser) => {
      const keyboard = 400;
      const moved = browser === "Safari" ? keyboard : 0;
      await page!.becomePhone();
      await page!.navigate(harness!.url("/porta"));
      await page!.waitForText("Mock Default");
      await page!.tap(".chat-input:enabled");
      await page!.fill(".chat-input", "Keep typing");
      const isWriting = `document.activeElement.matches(".chat-input")`;
      await page!.waitFor(isWriting);

      await page!.evaluate(`(() => {
        const behind = document.createElement("div");
        behind.style.cssText =
          "position: absolute; top: 100%; width: 1px; height: ${keyboard}px";
        document.body.append(behind);
        scrollTo(0, ${moved});
        Object.defineProperty(window, "visualViewport", {
          value: Object.assign(new EventTarget(),{
            offsetTop: ${keyboard},
            pageTop: ${keyboard},
            height: innerHeight - ${keyboard},
          }),
        });
      })()`);
      expect(await page!.evaluate("scrollY")).toBe(moved);

      /** The options that one can see from top to bottom. */
      const inSight = () =>
        page!.evaluate<string[]>(`(() => {
          const isOnScreen = (y) =>
            y > ${keyboard - moved} && y < innerHeight - ${moved};
          return [...document.querySelectorAll('[role="option"]')]
            .filter((option) => {
              const { left, right, top, bottom } = option.getBoundingClientRect();
              const x = (left + right) / 2;
              return [top + 1, bottom - 1].every(
                (y) =>
                  isOnScreen(y) &&
                  option.contains(document.elementFromPoint(x, y)),
              );
            })
            .map((option) => option.firstChild.textContent);
        })()`);
      for (const [name, options] of [
        ["Model", ["Mock Default"]],
        ["Planner mode", ["Fast", "Plan"]],
      ] as const) {
        const list = `[role="listbox"][aria-label="${name}"]`;
        await page!.tap(`[role="combobox"][aria-label="${name}"]`);
        await page!.waitFor(`!!document.querySelector('${list}')`);
        expect(await inSight()).toEqual(options);
        const size = () =>
          page!.evaluate<number>(
            `parseFloat(document.querySelector('${list}').style.maxHeight)`,
          );
        const height = await size();
        await page!.evaluate(
          `visualViewport.pageTop += 20; visualViewport.dispatchEvent(new Event("scroll"))`,
        );
        expect(await size()).toBe(height - 20);
        await page!.evaluate(
          `visualViewport.pageTop -= 20; visualViewport.dispatchEvent(new Event("resize"))`,
        );
        expect(await size()).toBe(height);
        await page!.tap(`${list} > :last-child`);
        await page!.waitFor(`!document.querySelector('${list}')`);
        // Whoever writes goes on with it, so the keyboard stays.
        expect(await page!.evaluate(isWriting)).toBe(true);
        expect(await page!.evaluate("document.activeElement.value")).toBe(
          "Keep typing",
        );
      }
      expect(
        await page!.evaluate(
          `document.querySelector('[aria-label="Planner mode"]').textContent`,
        ),
      ).toContain("Plan");
    },
  );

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
    await page!.waitFor(`!document.querySelector(".approve-btn")`, {
      description: "the request to be over",
    });
    await openWork();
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
    await page!.waitFor(`!document.querySelector(".approve-btn")`, {
      description: "the request to be over",
    });
    await openWork();
    await page!.waitForText("Canceled");

    expect(app.api.answers).toEqual([]);
    expect(await page!.exists(".approve-btn")).toBe(false);
  });

  it("keeps a card in its place that opens at the end", async () => {
    const app = harness!;
    const plan = Array.from({ length: 80 }, (_, i) => `${i + 1}. Do it`);
    const note = (index: number): TranscriptItem => ({
      kind: "agent_message",
      text: textOf(index),
    });
    const items: TranscriptItem[] = [
      TASK,
      ...Array.from({ length: 24 }, (_, index) => note(index)),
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
    await openWork();
    // The steps of a turn that is over begin with the first one.
    await page!.evaluate(`{
      const steps = document.querySelector(".work-panel .chat-area");
      steps.scrollTop = steps.scrollHeight;
    }`);
    await delay(200);
    const place = await placeOf(HEADER);
    await page!.click(HEADER);
    await page!.waitFor(
      `Boolean(document.querySelector(".implementation-plan-block[open]"))`,
      { description: "the plan to open" },
    );
    await delay(200);
    expect(Math.abs((await placeOf(HEADER)) - place)).toBeLessThan(2);

    // Closed again, it is at the end, where the list follows new messages.
    await page!.click(HEADER);
    await delay(200);
    app.api.setConversationItems("conv-plan", [
      ...items,
      ...Array.from({ length: 24 }, (_, index) => note(index + 24)),
    ]);
    await page!.evaluate(`window.dispatchEvent(new Event("focus"))`);
    await page!.waitForText("Message 47");
    expect(await placeOf(".message")).toBeLessThan(
      await page!.evaluate<number>("innerHeight"),
    );
  });

  describe("the work beside a long chat", () => {
    const LINE = `document.querySelector(".turn-line")`;
    const placeOfLine = () =>
      page!.evaluate<number>(`${LINE}.getBoundingClientRect().top`);

    /**
     * Opens a chat where only one turn has steps, and scrolls there. With less
     * room, its messages need more lines.
     */
    async function readTurn(id: string) {
      const said = Array.from({ length: 60 }, (_, index) => message(index, 60));
      harness!.api.createConversation(id, {
        items: [
          ...said.slice(0, 31),
          command("pnpm test"),
          ...said.slice(31),
        ],
      });
      await page!.navigate(harness!.url(`/porta/${id}`));
      await page!.waitForText("Message 59");
      await page!.waitFor(`document.fonts.status === "loaded"`);
      expect(await page!.bodyText()).not.toContain("pnpm test");
      await page!.evaluate(`${LINE}.scrollIntoView({ block: "center" })`);
      await delay(200);
    }
    const fits = () =>
      page!.evaluate<boolean>(
        `document.documentElement.scrollWidth <= innerWidth &&
          document.querySelector(".work-panel").getBoundingClientRect().right <= innerWidth`,
      );
    const waitForChat = () =>
      page!.waitFor(`!document.querySelector(".work-panel")`, {
        description: "the work to close",
      });

    it("keeps the reader's place on a wide screen, and is there again later", async () => {
      await page!.resize(1440);
      await readTurn("conv-wide");
      const place = await placeOfLine();
      const width = () =>
        page!.evaluate<number>(
          `document.querySelector(".work-main").getBoundingClientRect().width`,
        );
      const before = await width();
      await page!.click(".turn-line");
      await page!.waitForText("pnpm test");
      expect(await width()).toBeLessThan(before);
      expect(await fits()).toBe(true);
      await delay(200);
      expect(Math.abs((await placeOfLine()) - place)).toBeLessThan(2);

      await page!.navigate(harness!.url("/porta/conv-wide"));
      await page!.waitForText("pnpm test");
      await page!.click('[aria-label="Close work"]');
      await waitForChat();
      expect(await width()).toBe(before);
    });

    it("covers the chat on a phone, and gives it back as it was", async () => {
      await page!.becomePhone();
      await readTurn("conv-phone");
      const place = await placeOfLine();
      const open = async () => {
        await page!.tap(".turn-line");
        await page!.waitFor(
          `document.querySelector(".work-drawer .work-panel")?.getAnimations().length === 0`,
          { description: "the work to slide in" },
        );
        expect(await page!.bodyText()).toContain("pnpm test");
        expect(await fits()).toBe(true);
        expect(
          await page!.evaluate<boolean>(
            `document.querySelector(".work-drawer").contains(document.activeElement)`,
          ),
        ).toBe(true);
      };

      await open();
      await page!.pressEscape();
      await waitForChat();
      expect(await placeOfLine()).toBe(place);

      await open();
      await page!.evaluate(`{
        const beside = document.querySelector(".work-drawer");
        beside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        beside.click();
      }`);
      await waitForChat();

      await open();
      await page!.tap('[aria-label="Close work"]');
      await waitForChat();
      expect(await placeOfLine()).toBe(place);
    });
  });

  it("finds the question above a turn with more steps than a page", async () => {
    const app = harness!;
    app.api.createConversation("conv-steps", {
      items: [
        TASK,
        ...Array.from({ length: 250 }, (_, index) =>
          command(`step-${index}`, index % 2),
        ),
        { kind: "agent_message", text: "All done" },
      ],
    });

    await page!.navigate(app.url("/porta/conv-steps"));
    await page!.waitForText("Run the tests");
    await page!.waitForText("250 steps");
    expect(await page!.count(".chat-area .message")).toBe(2);
    await openWork();
    expect(await page!.count(".work-panel .command-card")).toBe(250);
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
