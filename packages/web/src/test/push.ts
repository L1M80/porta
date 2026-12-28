import { vi } from "vitest";
import type { SubscribeRequest } from "../contract";

/** Two servers, or one that has lost its first key. */
export const KEYS = ["-_", "_-"].map((pair) => `B${pair.repeat(42)}wA`);

type Answer = [status: number, body: object | string];

/** The push service does not take messages for the subscription. */
export const REFUSED: Answer = [
  409,
  { error: "The push service did not accept the notification." },
];

/**
 * A phone with push notifications, which jsdom lacks, and the Porta server that
 * sends them. `log` has in order what both were asked for.
 */
export class FakePush extends EventTarget {
  readonly log: string[] = [];
  permission: NotificationPermission = "default";
  /** What the human says when the browser asks them. */
  says: NotificationPermission = "granted";
  /** Why the browser cannot subscribe. */
  failure?: Error;
  subscription: PushSubscription | null = null;
  /** The push service has dropped the subscription with this endpoint. */
  dropped?: string;
  serverKey = KEYS[0];
  /** In place of the usual answers, by path. */
  answers: Record<string, Answer | Error> = {};
  /** What the server knows. */
  told?: SubscribeRequest;
  /** The notifications that the page itself has shown. */
  readonly shown: object[] = [];
  private made = 0;

  readonly ready = Promise.resolve({
    scope: "http://localhost:3000/porta/",
    pushManager: {
      getSubscription: async () => this.subscription,
      subscribe: async (options: PushSubscriptionOptionsInit) => {
        this.log.push("subscribe");
        if (this.failure) throw this.failure;
        if (!options.userVisibleOnly) throw new Error("Nothing may be hidden");
        if (this.subscription) throw new Error("There is one already");
        return this.subscribeFor(options.applicationServerKey as string);
      },
    },
    showNotification: async (title: string, options: NotificationOptions) => {
      if (this.permission !== "granted") throw new TypeError("Not allowed");
      this.shown.push({ title, ...options });
    },
  });
  readonly getRegistration = () => this.ready;
  readonly register = async (script: string) => {
    this.log.push(`register ${script}`);
    return this.ready;
  };

  constructor() {
    super();
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.stubGlobal("PushManager", class {});
    vi.stubGlobal(
      "Notification",
      Object.defineProperty(
        { requestPermission: () => this.ask() },
        "permission",
        { get: () => this.permission },
      ),
    );
    vi.stubGlobal(
      "fetch",
      async (url: string, { body }: RequestInit = {}): Promise<Response> =>
        this.respond(url, body as string),
    );
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: this,
    });
  }

  /** After this, the browser is as jsdom has made it. */
  remove() {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "serviceWorker");
  }

  /** The browser has a subscription for the server with this key. */
  subscribeFor(publicKey: string): PushSubscription {
    const endpoint = `https://web.push.apple.com/${++this.made}`;
    const base64 = publicKey.replaceAll("-", "+").replaceAll("_", "/");
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    this.subscription = {
      endpoint,
      options: { applicationServerKey: bytes.buffer, userVisibleOnly: true },
      toJSON: () => ({
        endpoint,
        expirationTime: null,
        keys: { p256dh: "key", auth: "secret" },
      }),
      unsubscribe: async () => {
        this.log.push("unsubscribe");
        this.subscription = null;
        return true;
      },
    } as Partial<PushSubscription> as PushSubscription;
    return this.subscription;
  }

  private async ask() {
    this.log.push("ask");
    this.permission = this.says;
    return this.says;
  }

  private respond(path: string, body: string): Response {
    this.log.push(path);
    const answer = this.answers[path] ?? this.usualAnswer(path, body);
    if (answer instanceof Error) throw answer;
    const [status, content] = answer;
    return typeof content === "string"
      ? new Response(content, { status })
      : Response.json(content, { status });
  }

  private usualAnswer(path: string, body: string): Answer {
    if (path === "/api/push") return [200, { publicKey: this.serverKey }];
    const request = JSON.parse(body) as SubscribeRequest;
    if (path === "/api/push/subscribe") {
      if (request.endpoint === this.dropped) return REFUSED;
      this.told = request;
    } else if (request.endpoint === this.told?.endpoint) {
      this.told = undefined;
    }
    return [200, { ok: true }];
  }
}
