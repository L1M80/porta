/** /api/push: which browsers get notifications, also while Porta is closed. */

import { Hono } from "hono";
import type { PushResponse, UnsubscribeRequest } from "../contract/index.js";
import type { ThreadHub } from "../hub/thread-hub.js";
import { object, text } from "../parse.js";
import type { Notifier } from "../push/notifier.js";
import { subscribeRequest } from "../push/subscription.js";
import { handleHubError, limitBody, readBody } from "./guard.js";

const unsubscribeRequest = object<UnsubscribeRequest>({ endpoint: text });

/** @param onFirst Called when a browser wants them, and none did before. */
export function pushRoutes(
  notifier: Notifier,
  hub: ThreadHub,
  onFirst: () => void,
): Hono {
  const app = new Hono();
  app.onError(handleHubError);
  app.use("*", limitBody, async (_c, next) => {
    // Two servers that write the same file would undo each other's changes.
    hub.claimFolder();
    await next();
  });

  app.get("/", (c) => {
    const response: PushResponse = { publicKey: notifier.publicKey };
    return c.json(response);
  });

  app.post("/subscribe", async (c) => {
    const isFirst = !notifier.hasSubscribers();
    const { isNew, ...subscription } = await readBody(c, subscribeRequest);
    await notifier.subscribe(subscription, isNew);
    if (isFirst) onFirst();
    return c.json({ ok: true });
  });

  app.post("/unsubscribe", async (c) => {
    const { endpoint } = await readBody(c, unsubscribeRequest);
    notifier.unsubscribe(endpoint);
    return c.json({ ok: true });
  });

  return app;
}
