/**
 * Notifications for a phone. The Porta server sends them to the push service of
 * its browser, so they arrive while Porta is closed, too.
 *
 * Nothing about them is stored here: whether they are on is what the browser
 * says.
 */

import { PORTA_BASE_PATH } from "../basePath";
import type {
  PushResponse,
  SubscribeRequest,
  UnsubscribeRequest,
} from "../contract";
import { describeError } from "../utils/describeError";
import { HttpError, request } from "./client";

/** The build pulls push-worker.js into the service worker that it generates. */
const WORKER = import.meta.env.PROD ? "sw.js" : "push-worker.js";

/** What a browser needs to subscribe. */
export interface PushAccess {
  worker: ServiceWorkerRegistration;
  /** The key of the Porta server. */
  publicKey: string;
}

export async function getPushAccess(): Promise<PushAccess> {
  const [{ publicKey }] = await Promise.all([
    request<PushResponse>("/api/push"),
    navigator.serviceWorker.register(`${PORTA_BASE_PATH}${WORKER}`),
  ]);
  return { publicKey, worker: await navigator.serviceWorker.ready };
}

export async function findSubscription(): Promise<PushSubscription | null> {
  try {
    const worker = await navigator.serviceWorker.getRegistration();
    return (await worker?.pushManager.getSubscription()) ?? null;
  } catch {
    // Not every browser has push notifications, or has them on every address.
    return null;
  }
}

/** Asks the human first unless they have agreed. That needs a click. */
export async function subscribe({
  worker,
  publicKey,
}: PushAccess): Promise<void> {
  const subscription = await worker.pushManager
    .subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
    .catch(({ message }: Error) => {
      throw new Error(
        `This browser could not reach its push service (${message}). Check the internet connection, or try another browser.`,
      );
    });
  try {
    await introduce(subscription, true);
  } catch (err) {
    // It would look as if notifications were on.
    await subscription.unsubscribe();
    throw err;
  }
}

export async function unsubscribe(
  subscription: PushSubscription,
): Promise<void> {
  try {
    await subscription.unsubscribe();
  } finally {
    // Try both sides even if the browser could not reach its push service.
    // If the server is down the push service tells it on the next delivery.
    await post("unsubscribe", { endpoint: subscription.endpoint }).catch(
      () => {},
    );
  }
}

/** Computers used to subscribe too. Their pages now notify locally. */
export async function stopPush(): Promise<void> {
  const subscription = await findSubscription();
  if (subscription) await unsubscribe(subscription);
}

let running: Promise<PushAccess | undefined> | undefined;

/**
 * Asks the server whether it still knows this browser. If the subscription does
 * not work any more, a new one takes its place. Resolves to nothing when
 * notifications are off after that.
 */
export function keepSubscribed(): Promise<PushAccess | undefined> {
  // A page and its settings that begin together would undo each other's work.
  running ??= checkSubscription().finally(() => (running = undefined));
  return running;
}

async function checkSubscription(): Promise<PushAccess | undefined> {
  const subscription = await findSubscription();
  if (!subscription) return undefined;
  const access = await getPushAccess();
  if (keyOf(subscription) === access.publicKey) {
    try {
      await introduce(subscription);
      return access;
    } catch (err) {
      const isForgotten = err instanceof HttpError && err.status === 409;
      if (!isForgotten) throw err;
    }
  }
  await unsubscribe(subscription);
  try {
    await subscribe(access);
    return access;
  } catch (err) {
    await tellThatTheyAreOff(access.worker, describeError(err));
    return undefined;
  }
}

/** Without this, the human would wait for notifications that never come. */
async function tellThatTheyAreOff(
  worker: ServiceWorkerRegistration,
  reason: string,
): Promise<void> {
  const settings = `${PORTA_BASE_PATH}unknown/settings`;
  await worker
    .showNotification("Notifications are off", {
      body: reason,
      tag: "porta:off",
      icon: `${PORTA_BASE_PATH}icons/icon-192.png`,
      data: { url: new URL(settings, window.location.origin).href },
    })
    .catch(() => {
      // The human does not want them any more.
    });
}

async function introduce(
  subscription: PushSubscription,
  isNew?: boolean,
): Promise<void> {
  const { endpoint, keys } = subscription.toJSON() as SubscribeRequest;
  const page = new URL(PORTA_BASE_PATH, window.location.origin).href;
  await post("subscribe", { endpoint, keys, page, isNew });
}

const post = (
  action: "subscribe" | "unsubscribe",
  body: SubscribeRequest | UnsubscribeRequest,
) =>
  request(`/api/push/${action}`, {
    method: "POST",
    body: JSON.stringify(body),
  });

/** The key of the server that it was made for, in base64url. */
function keyOf({ options }: PushSubscription): string {
  const bytes = new Uint8Array(options.applicationServerKey ?? []);
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
