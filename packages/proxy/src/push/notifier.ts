/**
 * Sends notifications to the browsers that want them.
 *
 * The payload has the format of Declarative Web Push. iOS and macOS show it by
 * themselves, and Porta's service worker does so everywhere else.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { conflict, HubError } from "../hub/errors.js";
import { saved } from "../hub/thread-hub.js";
import { encrypt } from "./encryption.js";
import type { Presence } from "./presence.js";
import type { PushStore, Subscription } from "./push-store.js";
import { Vapid } from "./vapid.js";

export interface Notice {
  title: string;
  body: string;
  /** A later one with the same tag takes its place. */
  tag: string;
  /** What a click opens, below the address of the app: "porta/th_1". */
  path: string;
}

const GREETING: Notice = {
  title: "Notifications are on",
  body: "Porta tells you here when an agent asks something or has finished.",
  tag: "porta:on",
  path: "",
};

/** How long the push service keeps it for a device that is offline. */
const KEEP_SECONDS = 24 * 60 * 60;
/** A push service that takes longer to answer gets the notice once more. */
const TIMEOUT_MS = 30_000;
/** The pauses before each new try, for example while the internet is away. */
const RETRY_MS = [15_000, 60_000, 5 * 60_000, 15 * 60_000];

export class Notifier {
  private readonly store: PushStore;
  private readonly presence: Presence;
  private readonly retryMs: number[];
  /** By tag, while a notice is on its way. */
  private readonly newest = new Map<string, Notice>();
  private vapid: Vapid | undefined;

  constructor(store: PushStore, presence: Presence, retryMs = RETRY_MS) {
    this.store = store;
    this.presence = presence;
    this.retryMs = retryMs;
  }

  /** The key for which browsers have to subscribe. */
  get publicKey(): string {
    return saved(() => this.signer()).publicKey;
  }

  /**
   * A browser that is new gets a first notification. That proves the whole way
   * up to its push service, and without it the browser is not remembered.
   */
  async subscribe(subscription: Subscription): Promise<void> {
    const isKnown = saved(() => this.store.list()).some(
      ({ endpoint }) => endpoint === subscription.endpoint,
    );
    if (!isKnown) await this.greet(subscription);
    saved(() => this.store.add(subscription));
  }

  unsubscribe(endpoint: string): void {
    saved(() => this.store.remove(endpoint));
  }

  hasSubscribers(): boolean {
    return this.subscriptions().length > 0;
  }

  /**
   * Tells every browser, except those that show the conversation to somebody
   * right now. Those that cannot be reached get it later, unless a newer notice
   * with the same tag has come by then, or `isStillNews` says no. Never rejects.
   */
  async notify(
    conversationId: string,
    notice: Notice,
    isStillNews: () => boolean | Promise<boolean> = () => true,
  ): Promise<void> {
    const { tag } = notice;
    this.newest.set(tag, notice);
    let missedBy = await this.tell(conversationId, notice);
    for (const pause of this.retryMs) {
      if (missedBy.length === 0) break;
      await sleep(pause, undefined, { ref: false });
      if (!(await isStillNews()) || this.newest.get(tag) !== notice) break;
      missedBy = await this.tell(conversationId, notice, missedBy);
    }
    if (this.newest.get(tag) === notice) this.newest.delete(tag);
  }

  /** Returns the addresses of the browsers that could not be reached. */
  private async tell(
    conversationId: string,
    notice: Notice,
    addresses?: string[],
  ): Promise<string[]> {
    const subscriptions = this.subscriptions().filter(
      ({ endpoint }) => !addresses || addresses.includes(endpoint),
    );
    if (subscriptions.length === 0) return [];
    const outcomes = await Promise.all(
      subscriptions.map(async (subscription) =>
        (await this.presence.isAt(conversationId, subscription.endpoint))
          ? "there"
          : this.send(subscription, notice),
      ),
    );
    const those = (...wanted: string[]) =>
      subscriptions.flatMap(({ endpoint }, index) =>
        wanted.includes(outcomes[index]) ? [endpoint] : [],
      );
    for (const endpoint of those("gone"))
      this.attempt(() => this.store.remove(endpoint));
    console.log(
      `[push] ${notice.tag}: sent to ${those("sent").length} of ${subscriptions.length} browsers, ${those("there").length} had it in front`,
    );
    return those("busy", "unreachable");
  }

  private async greet(subscription: Subscription): Promise<void> {
    const outcome = await this.send(subscription, GREETING);
    if (outcome === "unreachable") {
      const { host } = new URL(subscription.endpoint);
      const reason = `Porta could not reach ${host}, which delivers the notifications for this browser. Check the internet connection of the computer that runs Porta.`;
      throw new HubError(503, "push_unreachable", reason);
    }
    if (outcome !== "sent") {
      throw conflict(
        "push_refused",
        "The push service of this browser did not accept the notification. Try again.",
      );
    }
  }

  private async send(
    { endpoint, keys, page }: Subscription,
    { title, body, tag, path }: Notice,
  ): Promise<"sent" | "gone" | "refused" | "busy" | "unreachable"> {
    // The rest of the address is a secret of the browser. No log may have it.
    const { host } = new URL(endpoint);
    const notification = { title, body, tag, navigate: `${page}${path}` };
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: this.signer().authorize(endpoint),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: String(KEEP_SECONDS),
          Urgency: "high",
        },
        body: encrypt(JSON.stringify({ web_push: 8030, notification }), keys),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const { ok, status } = response;
      if (ok) {
        void response.body?.cancel();
        return "sent";
      }
      const reason = await reasonIn(response);
      const answer = [status, reason].filter(Boolean).join(": ");
      console.warn(`[push] ${host} answered with ${answer}`);
      if (status === 404 || status === 410) return "gone";
      return status === 429 || status >= 500 ? "busy" : "refused";
    } catch (err) {
      const { name, cause } = err as Error;
      const reason = (cause as NodeJS.ErrnoException | undefined)?.code ?? name;
      console.warn(`[push] could not send anything to ${host}: ${reason}`);
      return "unreachable";
    }
  }

  private subscriptions(): Subscription[] {
    return this.attempt(() => this.store.list()) ?? [];
  }

  /** For work that no request waits for. */
  private attempt<T>(work: () => T): T | undefined {
    try {
      return work();
    } catch (err) {
      console.error(`[push] ${(err as Error).message}`);
      return undefined;
    }
  }

  /** The key changes when somebody deletes the file while Porta runs. */
  private signer(): Vapid {
    const privateKey = this.store.privateKey();
    if (this.vapid?.privateKey !== privateKey)
      this.vapid = new Vapid(privateKey);
    return this.vapid;
  }
}

/** Why a push service has refused a message, if it says so. */
async function reasonIn({ body }: Response): Promise<string> {
  try {
    // The beginning is enough, however much there is.
    for await (const chunk of body ?? []) {
      const text = Buffer.from(chunk).toString().replace(/\s+/g, " ").trim();
      // It can repeat the address or the key, and no log may have them.
      return text.replace(/[\w%+/=.:~-]{40,}/g, "…").slice(0, 200);
    }
  } catch {
    // The status is known, and that is what counts.
  }
  return "";
}
