/**
 * Checks what a browser says about its subscription. Porta sends requests to
 * the address in it, so nothing but a push service will do.
 */

import { ECDH } from "node:crypto";
import type { SubscribeRequest } from "../contract/index.js";
import {
  flag,
  matching,
  object,
  optional,
  reject,
  type Parser,
} from "../parse.js";
import type { Subscription } from "./push-store.js";

/** The hosts of the push services. Some have one below them for each region. */
const PUSH_SERVICES = [
  "push.apple.com",
  "fcm.googleapis.com",
  "jmt17.google.com", // Chrome before its stable version
  "push.services.mozilla.com",
  "notify.windows.com",
];

const MAX_ENDPOINT_CHARS = 2_000;
/** Every notification holds it, and has room for no more than 4 KB. */
const MAX_PAGE_CHARS = 500;

const readUrl = (value: unknown, maxLength: number): URL | undefined =>
  typeof value === "string" && value.length <= maxLength && URL.canParse(value)
    ? new URL(value)
    : undefined;

const endpoint: Parser<string> = (value, path) => {
  const url = readUrl(value, MAX_ENDPOINT_CHARS);
  const isPushService =
    url?.protocol === "https:" &&
    !`${url.username}${url.password}${url.port}` &&
    PUSH_SERVICES.some((host) => `.${url.hostname}`.endsWith(`.${host}`));
  return isPushService
    ? (value as string)
    : reject(path, "an address of a known push service");
};

/** Notifications open the pages below it. */
const page: Parser<string> = (value, path) => {
  const url = readUrl(value, MAX_PAGE_CHARS);
  const isPage =
    url !== undefined &&
    /^https?:$/.test(url.protocol) &&
    // In another form it could be longer once it is stored, and unreadable.
    value === `${url.origin}${url.pathname}` &&
    url.pathname.endsWith("/");
  return isPage ? value : reject(path, 'a web address that ends with "/"');
};

const publicKey: Parser<string> = (value, path) => {
  const key = matching(/^[\w-]{87}$/, "a public key")(value, path);
  try {
    ECDH.convertKey(key, "prime256v1", "base64url");
    return key;
  } catch {
    return reject(path, "a public key");
  }
};

const fields = {
  endpoint,
  keys: object<Subscription["keys"]>({
    p256dh: publicKey,
    auth: matching(/^[\w-]{22}$/, "a secret of 16 bytes"),
  }),
  page,
};

export const subscription: Parser<Subscription> = object(fields);

export const subscribeRequest: Parser<SubscribeRequest> = object({
  ...fields,
  isNew: optional(flag),
});
