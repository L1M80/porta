import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import { Presence } from "../presence.js";

const ANSWER_MS = 300;

/** The server's end of a page's connection. */
class Page extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  isAwake = true;
  /** What the server has asked it. */
  readonly questions: unknown[] = [];
  private endpoint: unknown = null;

  constructor(presence: Presence, conversationId: string) {
    super();
    presence.follow(this as unknown as WebSocket, conversationId);
  }

  says(frame: unknown): void {
    const data = typeof frame === "string" ? frame : JSON.stringify(frame);
    this.emit("message", Buffer.from(data));
  }

  isInFront(endpoint: unknown): void {
    this.endpoint = endpoint;
    this.says({ type: "presence", endpoint });
  }

  /** Nobody could tell the server yet. */
  leavesInSilence(): void {
    this.endpoint = null;
  }

  send(question: string): void {
    this.questions.push(JSON.parse(question));
    if (this.isAwake) setTimeout(() => this.isInFront(this.endpoint));
  }
}

describe("Presence", () => {
  let presence: Presence;
  let page: Page;

  beforeEach(() => {
    presence = new Presence(ANSWER_MS);
    page = new Page(presence, "th_1");
  });

  it("knows a browser only while it has the page in front", async () => {
    expect(await presence.isAt("th_1", "phone")).toBe(false);
    page.isInFront("phone");
    expect(await presence.isAt("th_1", "phone")).toBe(true);
    page.isInFront(null);
    expect(await presence.isAt("th_1", "phone")).toBe(false);
  });

  it("tells browsers and conversations apart", async () => {
    page.isInFront("phone");
    expect(await presence.isAt("th_1", "computer")).toBe(false);
    expect(await presence.isAt("th_2", "phone")).toBe(false);
    expect(page.questions).toEqual([]);
  });

  it("counts a browser as long as one of its pages is in front", async () => {
    const other = new Page(presence, "th_1");
    page.isInFront("computer");
    other.isInFront("computer");
    page.isInFront(null);
    expect(await presence.isAt("th_1", "computer")).toBe(true);
    other.isInFront(null);
    expect(await presence.isAt("th_1", "computer")).toBe(false);
  });

  it("forgets a page whose connection is gone", async () => {
    page.isInFront("phone");
    page.readyState = 2; // It is closing, and nobody is there any more.
    expect(await presence.isAt("th_1", "phone")).toBe(false);

    page.readyState = 1;
    page.emit("close");
    expect(await presence.isAt("th_1", "phone")).toBe(false);
  });

  it("does not believe a page that is asleep or out of reach", async () => {
    page.isInFront("phone");
    page.isAwake = false;
    expect(await presence.isAt("th_1", "phone")).toBe(false);
    expect(page.questions).toEqual([{ type: "presence" }]);

    // The phone has connected again through another network.
    const other = new Page(presence, "th_1");
    other.isInFront("phone");
    expect(await presence.isAt("th_1", "phone")).toBe(true);
    page.isAwake = true;
    other.isInFront(null);
    expect(await presence.isAt("th_1", "phone")).toBe(true);
  });

  it("hears from the page when somebody has just left it", async () => {
    page.isInFront("phone");
    page.leavesInSilence();
    expect(await presence.isAt("th_1", "phone")).toBe(false);
  });

  it("ignores everything else that a page says", async () => {
    page.isInFront("phone");
    for (const frame of [
      { type: "sync", fromOffset: 3 },
      { type: "refresh", endpoint: null },
      "presence",
      "not JSON",
      "null",
      "",
    ])
      page.says(frame);
    expect(await presence.isAt("th_1", "phone")).toBe(true);
    page.isInFront(7);
    expect(await presence.isAt("th_1", "phone")).toBe(false);
  });
});
