/**
 * Stands in for every push service, by taking the place of `fetch`. Nothing
 * that a test sends leaves this computer.
 */

import { vi } from "vitest";
import type { FakeBrowser } from "./fake-browser.js";

export interface PushRequest {
  endpoint: string;
  method?: string;
  headers: Headers;
  body: Buffer;
}

type Answer = number | { status: number; reason: string } | Error;

export class FakePushService {
  readonly requests: PushRequest[] = [];
  /** What it says to a request for an address, if it does not accept it. */
  readonly answers = new Map<string, Answer | (() => Answer | undefined)>();

  /** Undone by `vi.unstubAllGlobals()`. */
  constructor() {
    const { fetch } = globalThis;
    const isLocal = (url: string) => new URL(url).hostname === "127.0.0.1";
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) =>
      isLocal(url) ? fetch(url, init) : this.take(url, init),
    );
  }

  /** The notifications that a browser got, in this order. */
  shownBy(browser: FakeBrowser): Record<string, string>[] {
    return this.requests
      .filter(({ endpoint }) => endpoint === browser.subscription.endpoint)
      .map(({ body }) => {
        const { web_push, notification } = JSON.parse(browser.read(body));
        if (web_push !== 8030) throw new Error("No browser would show this.");
        return notification;
      });
  }

  private take(endpoint: string, init: RequestInit): Response {
    const { method, headers, body } = init;
    this.requests.push({
      endpoint,
      method,
      headers: new Headers(headers),
      body: Buffer.from((body ?? []) as Uint8Array),
    });
    const known = this.answers.get(endpoint);
    const answer = (typeof known === "function" ? known() : known) ?? 201;
    if (answer instanceof Error) throw answer;
    return typeof answer === "number"
      ? new Response(null, { status: answer })
      : new Response(answer.reason, answer);
  }
}
