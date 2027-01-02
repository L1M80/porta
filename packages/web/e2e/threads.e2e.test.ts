/** Shared threads: two clients, a real server and two scripted agents. */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CreateThreadResponse, ThreadSnapshot } from "../src/contract";
import { threadUrl } from "../src/utils/threadUrl";
import { API_PORT, AppHarness } from "./fixtures/appHarness";
import { shiftWhileOlderLoad } from "./fixtures/readingPlace";
import { ScriptedServer } from "./fixtures/scriptedServer";

type Page = Awaited<ReturnType<AppHarness["newPage"]>>;

let harness: AppHarness<ScriptedServer>;
let desktop: Page;
let phone: Page;

beforeAll(async () => {
  harness = await AppHarness.startWith(new ScriptedServer());
  desktop = await harness.newPage();
  phone = await harness.newPage();
});

afterAll(async () => {
  await harness?.stop();
});

/** Who said what, as the page shows it. Nobody has a name until it matters. */
const transcriptOn = (page: Page) =>
  page.evaluate<string[]>(
    `[...document.querySelectorAll(".turn .message > .message-body")].map(
      (element) => {
        const isOwn = element.closest(".message.user");
        const author = element.closest(".turn").querySelector(".agent-name");
        const body = element.cloneNode(true);
        body
          .querySelectorAll(".msg-actions, .quote")
          .forEach((control) => control.remove());
        const text = body.textContent.trim().split(/\\s+/).join(" ");
        const name = isOwn ? "You" : (author?.innerText ?? "The agent");
        return name + ": " + text;
      },
    )`,
  );

async function expectTranscript(lines: string[]) {
  for (const page of [desktop, phone]) {
    await expect
      .poll(() => transcriptOn(page), { timeout: 10_000 })
      .toEqual(lines);
  }
}

async function send(page: Page, text: string) {
  await page.waitFor(
    `document.querySelector(".chat-input")?.disabled === false`,
  );
  await page.fill(".chat-input", text);
  await page.waitFor(`!document.querySelector(".chat-send-btn").disabled`);
  await page.click(".chat-send-btn");
}

async function post<T>(path: string, body: object): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${API_PORT}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok).toBe(true);
  return (await response.json()) as T;
}

describe("a shared thread", () => {
  const transcript = [
    "You: How should we speed up the thread list?",
    "Codex: Put a small cache in front of the store.",
  ];

  it("starts with one agent and opens on a second client", async () => {
    await desktop.navigate(harness.url("/"));
    await desktop.waitForPath("/porta");
    await send(desktop, "How should we speed up the thread list?");
    await desktop.waitFor(`location.pathname.startsWith("/porta/th_")`);

    await phone.navigate(harness.url(await desktop.path()));
    // With one agent, it looks like any other chat.
    await expectTranscript([
      "You: How should we speed up the thread list?",
      "The agent: Put a small cache in front of the store.",
    ]);
  });

  it("takes in a second agent, which reads only what was selected", async () => {
    await desktop.clickText(".main-header button", "Invite");
    await desktop.select("Agent", "Claude Code");
    await desktop.clickText("dialog summary", "Session and history");
    await desktop.clickText("dialog label", "Selected");
    await desktop.waitFor(
      `document.querySelectorAll(".share-list .choice").length === 2`,
    );
    await desktop.evaluate(
      `document.querySelectorAll(".share-list .choice input")[1].click()`,
    );
    await desktop.clickText("dialog button", "Invite");
    await desktop.waitFor(`!document.querySelector("dialog")`);

    await phone.waitForText("Share with Claude Code");
    expect(await phone.count(".msg-actions .text-btn")).toBe(1);

    await send(desktop, "Challenge this design.");
    transcript.push(
      "You: Challenge this design.",
      "Claude Code: a small cache Who invalidates it? @codex Please answer.",
    );
    await expectTranscript(transcript);
  });

  it("lets one agent answer the other once the human allows it", async () => {
    await phone.clickText(".discussion-bar button", "Let them discuss");
    await phone.clickText(".discussion-bar button", "Start");
    transcript.push(
      "Codex: Who invalidates it? Each entry stores a version, so a stale one is never used.",
      "Claude Code: That settles it.",
    );
    await expectTranscript(transcript);
    await desktop.waitForText("No agent has a question to answer.");
    await desktop.clickText(".discussion-bar button", "Turn off");
    await phone.waitForText("The discussion ended after 2 turns.");
  });

  it("lets agents join in by themselves, and hides who has nothing to add", async () => {
    await phone.clickText(".discussion-bar button", "Let them discuss");
    await phone.clickText(
      ".discussion-bar label",
      "also join in by themselves",
    );
    // With no minimum, a single listener can answer without a separate bid.
    await phone.fill('[aria-label="Least number to speak"]', "0");
    await phone.clickText(".discussion-bar button", "Start");
    await desktop.waitForText("No agent has anything to add.");
    await expectTranscript(transcript);

    await send(desktop, "@codex Is the cache tested?");
    transcript.push(
      "You: @codex Is the cache tested?",
      "Codex: Yes, there are two tests.",
      "Claude Code: Neither of them covers a full cache.",
    );
    await expectTranscript(transcript);
    for (const page of [desktop, phone]) {
      await page.waitForText("No agent has anything to add.");
    }
  });

  it("lets the agent answer that wants to speak most, if that is enough", async () => {
    const setLeast = async (page: Page, number: string) => {
      await page.click('[aria-label="Change the settings"]');
      await page.fill('[aria-label="Least number to speak"]', number);
      await page.clickText(".discussion-bar button", "Save");
    };
    await phone.waitForText("Whoever wants to");
    await setLeast(desktop, "1");
    await send(phone, "What else is missing?");
    for (const page of [desktop, phone]) {
      await page.waitForText("Nobody speaks, because all numbers are below 1.");
    }
    await setLeast(phone, "0.5");
    transcript.push(
      "You: What else is missing?",
      "Claude Code: It has no limit.",
    );
    await expectTranscript(transcript);
    for (const page of [desktop, phone]) {
      await page.waitForText("Claude Code 0.9 · Codex 0.2");
      // Codex is the only listener now. Its 0.2 still cannot start a turn.
      await page.waitForText(
        "Nobody speaks, because all numbers are below 0.5.",
      );
    }
    await phone.clickText(".discussion-bar button", "Turn off");
    await desktop.waitForText("The discussion ended after 1 turn.");
  });

  it("asks for a permission on every client and takes one answer", async () => {
    await send(desktop, "@codex Run the tests");
    for (const page of [desktop, phone]) {
      await page.waitForText("Waiting for approval");
    }
    await phone.clickText("button", "Allow");
    transcript.push("You: @codex Run the tests", "Codex: All 12 tests pass.");
    await expectTranscript(transcript);
    expect(await desktop.exists(".approve-btn")).toBe(false);

    // What it did, and what the human said to that, stands apart.
    for (const page of [desktop, phone]) {
      expect(await page.bodyText()).not.toContain("pnpm test");
      await page.clickText(".turn-line span", "1 step");
      await page.waitForText("You allowed (Allow): Run this command?");
      await page.click('.work-panel [title="Toggle output"]');
      await page.waitForText("12 passed");
      await page.click('[aria-label="Close work"]');
      await page.waitFor(`!document.querySelector(".work-panel")`);
    }
  });

  it("hands a picture to an agent and shows it on every client", async () => {
    const drawing =
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>';
    await desktop.evaluate(`(() => {
      const picked = new DataTransfer();
      picked.items.add(
        new File([${JSON.stringify(drawing)}], "plan.svg", { type: "image/svg+xml" }),
      );
      const input = document.querySelector('input[type="file"]');
      input.files = picked.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await desktop.waitFor(
      `document.querySelector(".attachment-thumb img")?.naturalWidth === 40`,
    );
    await desktop.click(".chat-send-btn");

    // Agents do not take drawings, so it became a sharp photo of one.
    transcript.push("You: ", "Codex: I see: image/webp");
    await expectTranscript(transcript);
    expect(await desktop.exists(".attachment-thumb")).toBe(false);
    expect(await desktop.count(".message .message-media-thumb")).toBe(1);
    // The page on top. The browser loads no pictures for one that is covered.
    await phone.waitFor(
      `document.querySelector(".message .message-media-thumb")?.naturalWidth === 1024`,
    );
    await phone.click(".message .message-media-thumb");
    await phone.waitFor(
      `document.querySelector(".lightbox-img")?.naturalHeight === 512`,
    );
    await phone.evaluate(`(() => {
      const beside = document.querySelector(".lightbox-overlay");
      beside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      beside.click();
    })()`);
    await phone.waitFor(`!document.querySelector(".lightbox-img")`);
  });

  it("comes back after a restart and does not repeat what was going on", async () => {
    await send(desktop, "@codex Refactor everything");
    await phone.waitForText("Working on it");

    await harness.api.restart();
    transcript.push("You: @codex Refactor everything");
    for (const page of [desktop, phone]) {
      await page.waitForText("Codex did not finish this turn.");
      expect(await page.exists(".chat-stop-btn")).toBe(false);
    }
    await expectTranscript(transcript);

    await phone.navigate(harness.url(await desktop.path()));
    await expectTranscript(transcript);

    await phone.clickText("button", "Ask again");
    await phone.waitForText("Codex has no session");
  });

  it("keeps discussion on across a proxy restart and edits it from a phone without resuming the goal", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["codex", "claude-code"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
        driver: adapterId === "codex",
      })),
    });
    const path = "/api/threads/" + thread.id;
    const read = async () =>
      (await (
        await fetch(`http://127.0.0.1:${API_PORT}${path}`)
      ).json()) as ThreadSnapshot;
    await post(path + "/discussion", {
      action: "start",
      roundRobin: true,
      maxTurns: 8,
      goal: "Refactor everything",
    });
    await expect
      .poll(async () => (await read()).runs[0]?.nativeTurnId)
      .toBeTruthy();
    await harness.api.restart();
    await phone.navigate(harness.url(threadUrl(thread)));
    await phone.waitForText("Resume previous");
    await phone.clickText(".discussion-bar button", "Settings");
    await phone.clickText(
      ".discussion-bar label",
      "also join in by themselves",
    );
    await phone.tap('.discussion-form button[type="submit"]');
    await phone.waitForText("Resume previous");
    await phone.select("Who answers", "Whoever wants to");
    const before = await read();
    expect(before.thread.discussion).toMatchObject({
      status: "active",
      open: true,
      restart: { goal: true },
    });
    expect(before.runs).toHaveLength(1);
    await send(phone, "@claude-code Checking the cache without the GUI.");
    await phone.waitForText(
      "I can check the tests while the patch is in progress.",
    );
    const after = await read();
    expect(after.runs).toHaveLength(2);
    expect(after.runs[1].goalStep).toBeUndefined();
    expect(after.thread.discussion?.restart?.goal).toBe(true);

    await post(path + "/discussion", { action: "pause" });
    await phone.clickText(".discussion-bar button", "New messages only");
    await phone.waitForText("Resume previous");
    expect((await read()).runs).toHaveLength(2);
  });

  it("keeps the reader's place while older messages load", async () => {
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: [
        { environmentId: "local", adapterId: "codex", cwd: "/work/porta" },
      ],
    });
    for (let note = 1; note <= 120; note++) {
      await post(`/api/threads/${thread.id}/messages`, {
        clientMessageId: `note-${note}`,
        text: `Note ${note}\n\n${"More text. ".repeat(note % 7)}`,
        to: [],
      });
    }

    await phone.navigate(harness.url(threadUrl(thread)));
    await phone.waitForText("Note 120");
    expect(await shiftWhileOlderLoad(phone)).toBeLessThan(2);
  });

  it("keeps an unsent message addressed to the same agent on reload", async () => {
    await phone.navigate(harness.url("/porta"));
    await phone.waitFor(
      `!!document.querySelector('.new-chat-choices [aria-label="Agent"]')`,
    );
    await phone.select("Agent", "Claude Code", ".new-chat-choices");
    await phone.fill(".chat-input", "Review this");
    await phone.navigate(harness.url("/porta"));
    await phone.waitFor(
      `document.querySelector('.chat-input')?.value === "Review this"`,
    );
    await phone.waitFor(
      `document.querySelector('[aria-label="Agent"]')?.textContent.includes("Claude Code")`,
    );
    await phone.fill(".chat-input", "");
  });

  it("starts with Auto on a phone and changes access from the top without crowding the composer", async () => {
    await phone.becomePhone();
    await phone.resize(320);
    await phone.navigate(harness.url("/porta"));
    await phone.waitFor(
      `document.querySelector('header [aria-label="Access"]')?.textContent.includes("Auto")`,
    );
    await phone.tap('header [aria-label="Access"]');
    await phone.waitFor(`!!document.querySelector('header [role="listbox"]')`);
    await phone.tap('header [role="combobox"][aria-label="Access"]');
    const controls = () =>
      phone.evaluate(
        `[...document.querySelectorAll('.chat-input-wrap [role="combobox"]')].map(b => b.ariaLabel)`,
      );
    await phone.waitFor(`!!document.querySelector('[aria-label="Effort"]')`);
    expect(await controls()).toEqual(["Model", "Effort"]);
    await send(phone, "Start the cache patch");
    await phone.waitForText("Checking the cache without the GUI.");
    await phone.waitFor(`!!document.querySelector('[aria-label="Effort"]')`);
    expect(await controls()).toEqual(["Model", "Effort"]);
    const buttons = await phone.evaluate<{ left: number; right: number }[]>(
      `[...document.querySelectorAll(".chat-input-bottom button")].map(
        b => b.getBoundingClientRect().toJSON()
      )`,
    );
    expect(buttons).toHaveLength(5); // Attach, Model, Effort, Stop, Send
    let end = 0;
    for (const { left, right } of buttons) {
      expect(left).toBeGreaterThanOrEqual(end);
      expect(right).toBeGreaterThan(left);
      end = right;
    }
    expect(end).toBeLessThanOrEqual(320);
    await send(phone, "Test eviction too");
    await phone.waitForText("Added the patch and an eviction test.");
    await phone.tap('[aria-label="Participants and settings"]');
    await phone.waitFor(
      `document.querySelector('dialog [aria-label="Access"]')?.textContent.includes("Auto")`,
    );
    await phone.select("Access", "Careful", "dialog");
    await phone.waitFor(
      `document.querySelector('dialog [aria-label="Access"]')?.textContent.includes("Careful")`,
    );
    await phone.clickText("dialog button", "Close");
    const id = (await phone.path()).split("/").at(-1);
    const response = await fetch(
      `http://127.0.0.1:${API_PORT}/api/threads/${id}`,
    );
    const { thread, runs } = (await response.json()) as ThreadSnapshot;
    expect(runs).toMatchObject([{ access: "auto" }]);
    expect(thread.participants.find((p) => p.agent)?.agent?.access).toBe("ask");
  });

  it("invites an agent to the open thread on a phone without choosing a session or history", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: [
        { environmentId: "local", adapterId: "codex", cwd: "/work/porta" },
      ],
      message: {
        text: "How should we speed up the thread list?",
        clientMessageId: "invite-here",
      },
    });
    await phone.navigate(harness.url(threadUrl(thread)));
    await phone.waitForText("Put a small cache in front of the store.");
    const path = await phone.path();
    await phone.clickText(".main-header button", "Invite");
    await phone.waitForText("Invite to this thread");
    await phone.select("Agent", "Claude Code", "dialog");
    await phone.waitForText("Session and history");
    expect(await phone.count("dialog details[open]")).toBe(0);
    await phone.clickText("dialog button", "Invite");
    await phone.waitFor(`!document.querySelector("dialog")`);
    expect(await phone.path()).toBe(path);
    const response = await fetch(
      `http://127.0.0.1:${API_PORT}/api/threads/${thread.id}`,
    );
    const snapshot = (await response.json()) as ThreadSnapshot;
    const invited = snapshot.thread.participants.find(
      (p) => p.agent?.adapterId === "claude-code",
    )!;
    expect(invited.agent?.nativeSessionId).toBeUndefined();
    expect(invited.agent?.cwd).toBe("/work/porta");
    expect(invited.agent?.access).toBe("auto");
    expect(snapshot.messages).toHaveLength(2);
    for (const message of snapshot.messages)
      expect(message.audience).toContain(invited.id);
  });

  it("keeps the keyboard and addresses only the agent tapped on a phone", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["claude-code", "codex"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
      })),
    });
    await phone.navigate(harness.url(threadUrl(thread)));
    await phone.tap(".chat-input:enabled");
    await phone.fill(".chat-input", "Ask @co");
    await phone.tap('[aria-label="Mention"] [role="option"]');
    await phone.waitFor('document.activeElement.value === "Ask @codex "');
    expect(await phone.exists('[aria-label="Mention"]')).toBe(false);
    await phone.tap(".chat-send-btn");
    await phone.waitForText("Put a small cache in front of the store.");
    const response = await fetch(
      `http://127.0.0.1:${API_PORT}/api/threads/${thread.id}`,
    );
    const snapshot = (await response.json()) as ThreadSnapshot;
    const codex = snapshot.thread.participants.find(
      (p) => p.handle === "codex",
    );
    expect(snapshot.messages[0].to).toEqual([codex!.id]);
  });

  it("begins with several agents and updates each agent's effort independently", async () => {
    await phone.becomePhone();
    await phone.navigate(harness.url("/porta"));
    await phone.clickText(".main-header button", "Invite");
    await phone.select("Agent", "Claude Code", "dialog");
    await phone.select("Model", "Large", "dialog");
    await phone.select("Effort", "High", "dialog");
    await phone.clickText("dialog button", "Invite");
    await phone.waitForText("Claude Code");
    await phone.select("Access", "Writer", ".new-chat-choices");
    await phone.select("Effort", "Low", ".new-chat-choices");
    await send(phone, "How should we speed up the thread list?");
    await phone.waitFor(`location.pathname.startsWith("/porta/th_")`);

    // Claude bids higher. Codex now sees its question in the same round.
    await phone.waitForText("Who invalidates it?");
    await phone.waitForText("Each entry stores a version");
    const id = (await phone.path()).split("/").at(-1);
    const response = await fetch(
      `http://127.0.0.1:${API_PORT}/api/threads/${id}`,
    );
    const { thread } = (await response.json()) as ThreadSnapshot;
    expect(thread.participants.flatMap(({ agent }) => agent ?? [])).toEqual([
      expect.objectContaining({
        adapterId: "codex",
        access: "edit",
        effort: "low",
      }),
      expect.objectContaining({
        adapterId: "claude-code",
        access: "auto",
        model: "large",
        effort: "high",
        cwd: "/work/porta",
      }),
    ]);

    await phone.click('[aria-label="Participants and settings"]');
    const first = "dialog .agent-settings";
    const second = "dialog .agent-settings + .agent-settings";
    await phone.select("Effort", "Default", second);
    await phone.waitFor(
      `document.querySelector('${second} [aria-label="Effort"]')?.textContent.includes("Default")`,
    );
    await phone.select("Effort", "High", first);
    await phone.waitFor(
      `document.querySelector('${first} [aria-label="Effort"]')?.textContent.includes("High")`,
    );
    const latest = await fetch(
      `http://127.0.0.1:${API_PORT}/api/threads/${id}`,
    );
    const saved = (await latest.json()) as ThreadSnapshot;
    expect(
      saved.thread.participants
        .filter((p) => p.agent)
        .map((p) => p.agent?.effort),
    ).toEqual(["high", undefined]);
  });

  it("steers the assigned Driver from a second client without another turn", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["claude-code", "codex"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
        access: "edit",
      })),
    });
    const url = harness.url(threadUrl(thread));
    await desktop.navigate(url);
    await desktop.waitForText("Let them discuss");
    await desktop.click('[aria-label="Participants and settings"]');
    await desktop.select("Driver", "Codex", "dialog");
    await desktop.waitForText("Reviewer");
    await desktop.clickText("dialog button", "Close");
    await phone.navigate(url);
    await send(desktop, "Start the cache patch");
    await phone.waitForText("Checking the cache without the GUI.");
    await phone.waitForText("Add to current work");
    await send(phone, "Test eviction too");
    for (const page of [phone, desktop]) {
      await page.waitForText("Added the patch and an eviction test.");
      await page.waitForText("Codex: picked up during work");
    }
    const response = await fetch(
      `http://127.0.0.1:${API_PORT}/api/threads/${thread.id}`,
    );
    const { runs } = (await response.json()) as ThreadSnapshot;
    expect(runs).toMatchObject([
      {
        role: "driver",
        access: "edit",
        status: "completed",
        steers: [{ status: "accepted", started: true }],
      },
    ]);
  });

  it("Volunteers read the higher bid's answer before passing silently", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["codex", "claude-code"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
        driver: adapterId === "codex",
      })),
    });
    const url = harness.url(threadUrl(thread));
    await desktop.navigate(url);
    await phone.navigate(url);
    await phone.waitForText("Let them discuss");
    await phone.select("Who answers", "Volunteers");
    await send(phone, "We have two tests. What is missing?");
    const snapshot = async () =>
      (await (
        await fetch(`http://127.0.0.1:${API_PORT}/api/threads/${thread.id}`)
      ).json()) as ThreadSnapshot;
    await expect
      .poll(
        async () => (await snapshot()).runs.filter((r) => r.finishedAt).length,
      )
      .toBe(4);
    const { messages, runs } = await snapshot();
    expect(messages[0].volunteers).toBe(true);
    expect(
      runs.find((r) => r.role === "driver" && !r.bid)?.messageIds,
    ).toContain(messages[1].id);
    await expectTranscript([
      "You: We have two tests. What is missing?",
      "Claude Code: Neither of them covers a full cache.",
    ]);
    for (const page of [desktop, phone]) {
      await page.waitForText("To volunteers");
      await page.waitForText("Claude Code 0.9 · Codex 0.2");
      expect(await page.evaluate("document.body.innerText")).not.toMatch(
        /\[pass\]|had nothing to add/,
      );
    }
  });

  it("Everyone hands off a public update while the phone can still steer the Driver", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["claude-code", "codex"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
        access: "edit",
        driver: adapterId === "codex",
      })),
    });
    const url = harness.url(threadUrl(thread));
    await desktop.navigate(url);
    await phone.navigate(url);
    await desktop.waitForText("Let them discuss");
    await desktop.select("Who answers", "Everyone");
    await send(desktop, "Start the cache patch");
    const snapshot = async () =>
      (await (
        await fetch(`http://127.0.0.1:${API_PORT}/api/threads/${thread.id}`)
      ).json()) as ThreadSnapshot;
    const review = "I can check the tests while the patch is in progress.";
    for (const page of [desktop, phone]) {
      await page.waitForText(review);
      await page.waitForText("Codex 0.95");
      const messages = (await transcriptOn(page)).filter(
        (line) => !line.endsWith(": "),
      );
      expect(messages).toEqual([
        "You: Start the cache patch",
        "Codex: Checking the cache without the GUI.",
        "Claude Code: " + review,
      ]);
    }
    const before = await snapshot();
    expect(before.runs.filter((r) => r.bid)).toHaveLength(2);
    expect(before.runs.find((r) => !r.bid && r.role === "driver")?.status).toBe(
      "running",
    );
    await phone.waitForText("Add to current work");
    await send(phone, "Test eviction too");
    await desktop.waitForText("Added the patch and an eviction test.");
    const after = await snapshot();
    expect(after.runs).toHaveLength(4);
    expect(after.messages.filter((m) => m.progress)).toHaveLength(1);
    expect(
      after.runs.find((r) => !r.bid && r.role === "driver")?.steers,
    ).toMatchObject([{ status: "accepted" }]);
  });

  it("sends successive Whoever updates to the same working Driver from a phone", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["codex", "claude-code"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
        driver: adapterId === "codex",
      })),
    });
    const path = "/api/threads/" + thread.id;
    await post(path + "/discussion", {
      action: "start",
      open: true,
      maxTurns: 6,
    });
    await phone.navigate(harness.url(threadUrl(thread)));
    await phone.waitForText("Codex");
    await send(phone, "Start the cache patch");
    await phone.waitForText("Checking the cache without the GUI.");
    await phone.select("Who answers", "Whoever wants to");
    await phone.waitForText("Codex: live");
    await send(phone, "Include cache tests");
    await phone.waitForText("Codex: update accepted");
    await send(phone, "Test eviction too");
    await phone.waitForText("Added the patch and an eviction test.");
    const response = await fetch(`http://127.0.0.1:${API_PORT}${path}`);
    const { messages, runs } = (await response.json()) as ThreadSnapshot;
    const updates = messages.filter((m) => m.authorId === "human").slice(1);
    expect(updates.map((m) => [m.to, m.toAnybody])).toEqual([
      [[], true],
      [[], true],
    ]);
    expect(runs.filter((r) => !r.automatic)).toMatchObject([
      {
        status: "completed",
        steers: updates.map((m) => ({ messageId: m.id, status: "accepted" })),
      },
    ]);
  });

  it("keeps the Work tab across threads, and Everyone only in its own thread", async () => {
    const create = (title: string) =>
      post<CreateThreadResponse>("/api/threads", {
        title,
        project: { name: "porta", path: "/work/porta" },
        agents: ["codex", "claude-code"].map((adapterId) => ({
          adapterId,
          environmentId: "local",
          cwd: "/work/porta",
          driver: adapterId === "codex",
        })),
      });
    const { thread: first } = await create("Cache design");
    const { thread: other } = await create("Cache benchmarks");
    const page = await harness.newPage();
    const check = async (who: string) => {
      await page.waitFor(
        `document.querySelector('[aria-label="Who answers"] .model-selector-label')?.textContent.trim() === "${who}"`,
      );
      await page.waitFor(
        `document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === "Tasks"`,
      );
    };
    try {
      await page.resize(1280);
      await page.navigate(harness.url(threadUrl(first)));
      await page.waitForText("Let them discuss");
      if (await page.exists('button[aria-label="Work"][aria-expanded="false"]'))
        await page.click('button[aria-label="Work"]');
      await page.clickText('[role="tab"]', "Tasks");
      await page.select("Who answers", "Everyone");
      await check("Everyone");
      await page.clickText(".sidebar-item-title", other.title);
      await page.waitForPath(threadUrl(other));
      await check("Codex");
      await page.clickText(".sidebar-item-title", first.title);
      await page.waitForPath(threadUrl(first));
      await check("Everyone");
      await page.clickText('[role="tab"]', "Activity");
      await page.click('button[aria-label="Close work"]');
    } finally {
      await page.close();
    }
  });

  it("keeps both phone messages open when Codex is the Driver", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["codex", "claude-code"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
        driver: adapterId === "codex",
      })),
    });
    const path = "/api/threads/" + thread.id;
    await post(path + "/discussion", {
      action: "start",
      open: true,
      maxTurns: 6,
    });
    const url = harness.url(threadUrl(thread));
    const who = () =>
      phone.evaluate<string>(
        `document.querySelector('[aria-label="Who answers"] .model-selector-label')?.textContent.trim()`,
      );
    await phone.navigate(url);
    await expect.poll(who).toBe("Codex");
    await phone.select("Who answers", "Whoever wants to");
    await send(phone, "Who can check?");
    await phone.waitForText("To any agent");
    expect(await who()).toBe("Whoever wants to");
    await phone.navigate(url);
    await phone.waitForText("To any agent");
    expect(await who()).toBe("Whoever wants to");
    await send(phone, "Any other ideas?");
    await expect
      .poll(async () => {
        const response = await fetch(`http://127.0.0.1:${API_PORT}${path}`);
        const { messages } = (await response.json()) as ThreadSnapshot;
        return messages
          .filter((m) => m.authorId === "human")
          .map((m) => [m.to, m.toAnybody]);
      })
      .toEqual([
        [[], true],
        [[], true],
      ]);
  });

  it("shows and uses Auto on a Reviewer without giving it the Driver role", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["codex", "claude-code"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
        access: "auto",
        driver: adapterId === "codex",
      })),
    });
    await phone.navigate(harness.url(threadUrl(thread)));
    await phone.waitForText("Let them discuss");
    await phone.click('[aria-label="Participants and settings"]');
    await phone.waitForText(
      "Review only by instruction. Uses Auto for approvals.",
    );
    await phone.clickText("dialog button", "Close");
    await send(phone, "@claude-code Check the cache.");
    await phone.waitForText("Who invalidates it?");
    const response = await fetch(
      `http://127.0.0.1:${API_PORT}/api/threads/${thread.id}`,
    );
    const { runs } = (await response.json()) as ThreadSnapshot;
    expect(runs).toMatchObject([{ role: "reviewer", access: "auto" }]);
  });

  it("uses Auto for discussion replies but not for bids", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["codex", "claude-code"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
        access: "edit",
      })),
    });
    await phone.navigate(harness.url(threadUrl(thread)));
    await phone.waitForText("Let them discuss");
    await phone.click('[aria-label="Participants and settings"]');
    await phone.waitFor(
      `document.querySelectorAll('dialog .agent-settings').length === 2`,
    );
    await phone.select("Access", "Auto", "dialog .agent-settings");
    await phone.waitFor(
      `document.querySelector('dialog [aria-label="Access"]')?.textContent.includes("Auto")`,
    );
    await phone.select(
      "Access",
      "Auto",
      "dialog .agent-settings + .agent-settings",
    );
    await phone.waitFor(
      `document.querySelectorAll('dialog [aria-label="Access"]')[1]?.textContent.includes("Auto")`,
    );
    await phone.clickText("dialog button", "Close");
    await phone.clickText(".discussion-bar button", "Let them discuss");
    await phone.waitForText("Automatic review: Codex and Claude Code.");
    await phone.clickText(
      ".discussion-bar label",
      "also join in by themselves",
    );
    await phone.tap('.discussion-form button[type="submit"]');
    await phone.waitForText("Whoever wants to");
    await send(phone, "@codex Is the cache tested?");
    await phone.waitForText("It has no limit.");
    const response = await fetch(
      `http://127.0.0.1:${API_PORT}/api/threads/${thread.id}`,
    );
    const { runs } = (await response.json()) as ThreadSnapshot;
    const claude = thread.participants.find(
      ({ agent }) => agent?.adapterId === "claude-code",
    )!;
    expect(
      runs.filter(({ participantId }) => participantId === claude.id),
    ).toMatchObject([
      { access: "ask", automatic: true, bid: { confidence: 0.9 } },
      { access: "auto", automatic: true },
    ]);
  });

  it("adds a goal from a phone without replacing the open discussion, then verifies it", async () => {
    await phone.becomePhone();
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["codex", "claude-code"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
        access: "edit",
      })),
    });
    await phone.navigate(harness.url(threadUrl(thread)));
    await phone.waitForText("Let them discuss");
    await phone.clickText(".discussion-bar button", "Let them discuss");
    await phone.clickText(
      ".discussion-bar label",
      "also join in by themselves",
    );
    await phone.clickText(".discussion-bar label", "By time");
    await phone.tap('.discussion-form button[type="submit"]');
    await phone.waitForText("Whoever wants to");
    const read = async () =>
      (await (
        await fetch(`http://127.0.0.1:${API_PORT}/api/threads/${thread.id}`)
      ).json()) as ThreadSnapshot;
    const before = (await read()).thread.discussion!;
    await send(phone, "/goal Cover a full cache");
    await phone.waitForText("Save");
    await phone.waitFor(
      `document.querySelector('[aria-label="Hours (optional)"]')?.value === "8"`,
    );
    await phone.tap('.discussion-form button[type="submit"]');
    await phone.waitForText("Goal verified by a second agent after 3 turns.");
    await desktop.navigate(harness.url(threadUrl(thread)));
    await desktop.waitForText("Full-cache test passed.");
    const snapshot = await read();
    expect(snapshot.thread.discussion).toMatchObject({
      id: before.id,
      endsAt: before.endsAt,
      open: true,
      goal: "Cover a full cache",
      durationMinutes: 480,
      status: "ended",
      endReason: "goal_verified",
    });
    expect(snapshot.runs.filter((run) => run.bid)).toHaveLength(2);
    expect(
      snapshot.runs.filter((run) => !run.bid).map((run) => run.goalStep),
    ).toEqual([undefined, undefined, "verify"]);
    expect(snapshot.runs.every((run) => run.access === "ask")).toBe(true);
  });

  it("adds a folder from a phone, then starts a thread there from another client", async () => {
    const root = await mkdtemp(join(tmpdir(), "porta-project-"));
    const path = join(root, "my notes");
    try {
      await mkdir(path);
      await phone.becomePhone();
      await phone.navigate(harness.url("/porta"));
      await phone.tap('[aria-label="Open menu"]');
      await phone.clickText(".sidebar-actions button", "Add project");
      await phone.fill('[aria-label="Project folder"]', root);
      await phone.clickText("dialog button", "Open");
      await phone.clickText(".folder-browser button", "my notes");
      await phone.waitForText("No visible subfolders");
      await phone.tap(".modal-btn-primary:enabled");
      await phone.waitForPath("/my%20notes");
      const search = await phone.evaluate<string>("location.search");
      expect(search).toMatch(/^\?folder=/);

      await desktop.navigate(harness.url("/porta"));
      await desktop.waitFor(
        `document.querySelector(".workspace-group-path")?.textContent === ${JSON.stringify(path)}`,
      );
      await desktop.click(".project-actions .sidebar-icon-btn");
      await desktop.waitForPath("/my%20notes");
      expect(await desktop.evaluate("location.search")).toBe(search);
      await desktop.navigate(harness.url("/my%20notes" + search));
      await desktop.clickText(".main-header button", "Invite");
      await desktop.select("Agent", "Claude Code", "dialog");
      await desktop.clickText("dialog button", "Invite");
      await desktop.waitForText("Claude Code");
      await send(desktop, "Review my notes.");
      await desktop.waitFor(`location.pathname.startsWith("/my%20notes/th_")`);
      const id = (await desktop.path()).split("/").at(-1);
      const response = await fetch(
        `http://127.0.0.1:${API_PORT}/api/threads/${id}`,
      );
      const { thread } = (await response.json()) as ThreadSnapshot;
      expect(thread.project).toEqual({ name: "my notes", path });
      expect(
        thread.participants.flatMap(({ agent }) => agent?.cwd ?? []),
      ).toEqual([path, path]);
      await desktop.waitFor(
        `!!document.querySelector(".workspace-group:has(.project-actions) .sidebar-item.active")`,
      );
      await desktop.click(".project-actions .sidebar-item-menu-btn");
      await desktop.clickText(".context-menu button", "Remove project");
      await desktop.clickText("dialog button", "Remove project");
      await desktop.waitFor(
        `!document.querySelector(".project-actions") && !!document.querySelector(".sidebar-item.active")`,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps commands off the transcript and carries a child's result to a task and editable handoff", async () => {
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      title: "Cache eviction",
      agents: ["codex", "claude-code"].map((adapterId) => ({
        adapterId,
        environmentId: "local",
        cwd: "/work/porta",
      })),
    });
    const path = "/api/threads/" + thread.id;
    const driverId = thread.participants[1].id;
    const reviewerId = thread.participants[2].id;
    const { task } = await post<{ task: { id: string; revision: number } }>(
      path + "/tasks",
      {
        action: "create",
        fields: {
          title: "Cache policy",
          driverId,
          reviewerId,
          dependsOn: [],
          paths: ["src/cache.ts"],
        },
      },
    );
    await desktop.navigate(harness.url(threadUrl(thread)));
    await desktop.waitFor(`!!document.querySelector(".chat-input")`);
    await post(path + "/tasks/start", {
      id: task.id,
      revision: task.revision,
      participantId: driverId,
      role: "driver",
      text: "Review cache eviction",
      clientMessageId: "review",
    });
    await desktop.waitForText(
      "The cache now evicts the least recently used entry.",
    );
    expect(
      await desktop.evaluate(
        'document.querySelector(".work-main .chat-area").innerText',
      ),
    ).not.toMatch(/git diff|Eviction check passed/);
    await desktop.clickText(".turn-line span", "3 steps");
    await desktop.waitForText("git diff");
    expect(
      await desktop.evaluate(
        'document.querySelector(".work-main .chat-area").innerText',
      ),
    ).not.toMatch(/git diff|Eviction check passed/);
    await desktop.clickText("button", "Use child result");
    await desktop.clickText("dialog button", "Pin");
    await desktop.waitForText("Eviction check passed.");
    await desktop.clickText("button", "Eviction check passed.");
    await desktop.waitFor(
      `!!document.querySelector('dialog [aria-label="Quote to"]')`,
    );
    await desktop.select("Quote to", "Claude Code", "dialog");
    await desktop.clickText("dialog button", "Quote");
    await desktop.waitFor(
      `document.querySelector(".chat-input")?.value.includes("> Eviction check passed.")`,
    );
    await desktop.waitFor(
      `document.querySelector('[aria-label="Who answers"]')?.innerText.includes("Claude Code")`,
    );
    await desktop.click(".work-main .task-turn button");
    await desktop.clickText(".task-board button", "Review");
    await desktop.clickText(
      ".task-board button",
      "T1 · Eviction check passed.",
    );
    await desktop.waitFor(
      `document.querySelector(".task-board textarea").value === "Cache policy\\n\\n> Eviction check passed."`,
    );
    const response = await fetch(`http://127.0.0.1:${API_PORT}${path}`);
    const snapshot = (await response.json()) as ThreadSnapshot;
    expect(snapshot.runs).toHaveLength(1);
    expect(snapshot.artifacts).toMatchObject([
      {
        runId: snapshot.runs[0].id,
        itemId: "checker",
        childId: "worker-1",
        taskId: task.id,
        kind: "child",
      },
    ]);
    expect(snapshot.tasks![0].done).toBe(false);
  });

  it("does not approve two requests by double tapping the same spot", async () => {
    const agent = {
      environmentId: "local",
      adapterId: "codex",
      cwd: "/work/porta",
    };
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: [agent, agent],
      message: { clientMessageId: "double-tap", text: "Run the tests" },
    });
    await phone.becomePhone();
    await phone.navigate(harness.url(threadUrl(thread)));
    const allow = ".command-action-btn.approve";
    await phone.waitFor(`document.querySelectorAll("${allow}").length === 2`);
    await phone.tap(`.turn:last-of-type ${allow}`, 170);
    await phone.waitForText("All 12 tests pass.");
    await phone.waitFor(`document.querySelectorAll("${allow}").length === 1`);
    const response = await fetch(
      `http://127.0.0.1:${API_PORT}/api/threads/${thread.id}`,
    );
    const { approvals } = (await response.json()) as ThreadSnapshot;
    expect(approvals.filter(({ status }) => status === "pending")).toHaveLength(
      1,
    );
  });

  it.each(["manual", "auto"])(
    "shows a %s goal planned and reviewed by agents without manual task dispatch",
    async (mode) => {
      const { thread } = await post<CreateThreadResponse>("/api/threads", {
        agents: ["codex", "claude-code"].map((adapterId) => ({
          environmentId: "local",
          adapterId,
          access: "auto",
          cwd: "/work/porta",
          driver: adapterId === "codex",
        })),
      });
      if (mode === "auto")
        await post("/api/threads/" + thread.id + "/discussion", {
          action: "start",
          open: true,
          maxTurns: 8,
        });
      await phone.becomePhone();
      await phone.navigate(harness.url(threadUrl(thread)));
      if (mode === "auto") {
        await send(phone, "@codex Build an eviction policy");
      } else {
        await phone.waitForText("Let them discuss");
        await send(phone, "/goal Design and test eviction");
        await phone.tap('.discussion-form button[type="submit"]');
      }
      await phone.waitForText("Goal verified by a second agent after 6 turns.");
      await phone.click('button[aria-label="Work"]');
      await phone.clickText('[role="tab"]', "Tasks");
      await phone.waitForText("2 of 2 done");
      await phone.clickText(".task-board button", "Graph");
      await phone.waitFor(
        'document.querySelector(\'.task-link[data-from="T1"][data-to="T2"]\')?.dataset.look === "done"',
      );
      await phone.clickText(".task-board .task-title", "Exercise eviction");
      await phone.waitForText(
        mode === "auto"
          ? "Auto goal: Design and test eviction"
          : "Goal: Design and test eviction",
      );
      const snapshot = (await (
        await fetch(`http://127.0.0.1:${API_PORT}/api/threads/${thread.id}`)
      ).json()) as ThreadSnapshot;
      expect(snapshot.tasks).toMatchObject([
        { id: "T1", done: true },
        { id: "T2", done: true, dependsOn: ["T1"] },
      ]);
      expect(
        snapshot.runs.filter((r) => r.taskId).map((r) => [r.taskId, r.role]),
      ).toEqual([
        ["T1", "driver"],
        ["T1", "reviewer"],
        ["T2", "driver"],
        ["T2", "reviewer"],
      ]);
      expect(snapshot.runs.filter((r) => !r.automatic)).toHaveLength(
        mode === "auto" ? 1 : 0,
      );
      expect(snapshot.runs.every((r) => r.access === "auto")).toBe(true);
    },
  );

  it("starts and reviews from the same board on two clients without changing the conversation Driver", async () => {
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      title: "Release checklist",
      agents: ["codex", "claude-code"].map((adapterId) => ({
        environmentId: "local",
        adapterId,
        access: "auto",
        cwd: "/work/porta",
        driver: adapterId === "codex",
      })),
    });
    const path = "/api/threads/" + thread.id;
    const read = async () =>
      (await (
        await fetch(`http://127.0.0.1:${API_PORT}${path}`)
      ).json()) as ThreadSnapshot;
    await desktop.navigate(harness.url(threadUrl(thread)));
    await phone.becomePhone();
    await phone.navigate(harness.url(threadUrl(thread)));
    for (const page of [desktop, phone]) {
      await page.waitFor(`!!document.querySelector(".chat-input")`);
      if (await page.exists('button[aria-label="Work"][aria-expanded="false"]'))
        await page.click('button[aria-label="Work"]');
      await page.clickText('[role="tab"]', "Tasks");
    }
    await desktop.clickText(".task-board button", "New task");
    await desktop.fill('.task-board input[aria-label="Title"]', "Refresh docs");
    await desktop.clickText('[role="tab"]', "Activity");
    await desktop.click('button[aria-label="Close work"]');
    await desktop.click('button[aria-label="Work"]');
    await desktop.clickText('[role="tab"]', "Tasks");
    expect(
      await desktop.evaluate(
        `document.querySelector('.task-board input[aria-label="Title"]').value`,
      ),
    ).toBe("Refresh docs");
    await desktop.select("Driver", "Claude Code", ".task-board");
    await desktop.select("Reviewer", "Codex", ".task-board");
    await desktop.clickText(".task-board button", "Create");
    await phone.waitForText("Refresh docs");
    await phone.clickText(".task-board .task-title", "Refresh docs");
    await phone.clickText(".task-board button", "Start");
    await phone.clickText(".task-board button", "Send to Claude Code");
    await desktop.waitForText("To review");
    await desktop.clickText(".task-board .task-title", "Refresh docs");
    await desktop.clickText(".task-board button", "Review");
    await desktop.clickText(".task-board button", "Send to Codex");
    await phone.waitForText("Reviewed");
    await phone.clickText(".task-board button", "Mark done");
    await desktop.waitForText("Reopen");
    const after = await read();
    expect(after.tasks).toMatchObject([{ done: true, title: "Refresh docs" }]);
    const [codex, claude] = after.thread.participants.slice(1);
    expect(codex.agent?.driver).toBe(true);
    expect(
      after.runs.map(({ role, participantId, taskId, access }) => [
        role,
        participantId,
        taskId,
        access,
      ]),
    ).toEqual([
      ["driver", claude.id, "T1", "auto"],
      ["reviewer", codex.id, "T1", "auto"],
    ]);
  });

  it("keeps only Close at the right of the thread settings footer", async () => {
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: ["codex", "claude-code"].map((adapterId) => ({
        environmentId: "local",
        adapterId,
        cwd: "/work/porta",
        driver: adapterId === "codex",
      })),
    });
    await desktop.navigate(harness.url(threadUrl(thread)));
    await desktop.waitForText("Let them discuss");
    await desktop.click('[aria-label="Participants and settings"]');
    await desktop.waitForText("Work assignment");
    for (const width of [1280, 390]) {
      await desktop.resize(width);
      const footer = await desktop.evaluate(`(() => {
        const actions = document.querySelector("dialog .modal-actions");
        const row = actions.getBoundingClientRect();
        const button = actions.querySelector("button").getBoundingClientRect();
        return [actions.innerText.trim(), button.width < row.width / 2,
          Math.abs(button.right - row.right) < 1];
      })()`);
      expect(footer).toEqual(["Close", true, true]);
    }
    await desktop.clickText("dialog button", "Close");
    await desktop.waitFor(`!document.querySelector("dialog")`);
  });

  it("resizes and remembers both edges of the conversation independently", async () => {
    const { thread } = await post<CreateThreadResponse>("/api/threads", {
      agents: [
        { environmentId: "local", adapterId: "codex", cwd: "/work/porta" },
      ],
    });
    const url = harness.url(threadUrl(thread));
    const widths = () =>
      desktop.evaluate<number[]>(
        `[".sidebar", ".work-main", ".work-panel"].map(s =>
        Math.round(document.querySelector(s).getBoundingClientRect().width)
      )`,
      );
    await desktop.resize(1500);
    await desktop.navigate(url);
    await desktop.waitFor(`!!document.querySelector(".chat-input")`);
    if (
      await desktop.exists('button[aria-label="Work"][aria-expanded="false"]')
    )
      await desktop.click('button[aria-label="Work"]');
    await desktop.waitFor(`!!document.querySelector("aside.work-panel")`);
    const [left, chat, right] = await widths();
    await desktop.dragAcross(left, left + 70, 300);
    await expect.poll(widths).toEqual([left + 70, chat - 70, right]);
    const edge = 1500 - right;
    await desktop.dragAcross(edge, edge + 50, 300);
    const resized = [left + 70, chat - 20, right - 50];
    await expect.poll(widths).toEqual(resized);

    await desktop.navigate(url);
    await desktop.waitFor(`!!document.querySelector("aside.work-panel")`);
    await expect.poll(widths).toEqual(resized);
    await desktop.resize(1100);
    await expect.poll(async () => (await widths())[2]).toBeLessThan(resized[2]);
    const narrow = await widths();
    expect(narrow[1]).toBeGreaterThanOrEqual(320);
    expect(narrow[0] + narrow[1] + narrow[2]).toBe(1100);
    // Already at the limit; pressing further must not replace the wider preference.
    await desktop.evaluate(
      `document.querySelector('[role="separator"][aria-controls="work-panel"]')
        .dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowLeft", bubbles:true}))`,
    );
    await desktop.resize(1500);
    await expect.poll(widths).toEqual(resized);
  });
});
