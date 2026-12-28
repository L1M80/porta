/** Notifications, which reach a browser through its push service. */

/** GET /api/push */
export interface PushResponse {
  /** The key for which a browser has to subscribe, in base64url. */
  publicKey: string;
}

/**
 * POST /api/push/subscribe
 *
 * A browser says so again whenever it opens Porta. If Porta does not know the
 * subscription any more, it answers with 409, and the browser needs a new one.
 */
export interface SubscribeRequest {
  /** Where the push service takes messages for this browser. */
  endpoint: string;
  /** What the browser needs to read them, in base64url. */
  keys: { p256dh: string; auth: string };
  /** Where this browser opens Porta, such as "https://porta.example/app/". */
  page: string;
  /** The browser has subscribed right now. */
  isNew?: boolean;
}

/** POST /api/push/unsubscribe */
export interface UnsubscribeRequest {
  endpoint: string;
}

/** What a page says over the WebSocket of the conversation that it shows. */
export interface PresenceFrame {
  type: "presence";
  /**
   * The subscription of the browser, while somebody has the page in front of
   * them. This browser needs no notifications about the conversation then. Null
   * as soon as they do not.
   */
  endpoint: string | null;
}

/**
 * What the server asks a page that has said so, before it leaves its browser
 * out. The page answers with a PresenceFrame at once. One that is asleep, or
 * whose connection is dead, cannot do that.
 */
export interface PresenceQuestion {
  type: "presence";
}
