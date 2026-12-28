/**
 * Encrypts a message for one browser, so that the push service in between can
 * deliver it but not read it: RFC 8291, with the coding "aes128gcm" of RFC 8188.
 */

import { createCipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";

/** What the browser makes for each subscription, in base64url. */
export interface BrowserKeys {
  /** Its public key, a point on the curve P-256. */
  p256dh: string;
  /** A secret that only the browser and this server know. */
  auth: string;
}

/** Every push service takes messages of this size. */
const RECORD_BYTES = 4_096;
/** What is left after the header (86), the tag (16) and the end mark (1). */
const MAX_MESSAGE_BYTES = 3_993;
/** Marks the last record. There is only one. */
const END = Buffer.of(2);

/** Repeating them would give the message away, so only tests choose them. */
function newSecrets() {
  const sender = createECDH("prime256v1");
  sender.generateKeys();
  return { sender, salt: randomBytes(16) };
}

export function encrypt(
  message: string,
  { p256dh, auth }: BrowserKeys,
  { sender, salt } = newSecrets(),
): Buffer<ArrayBuffer> {
  const content = Buffer.from(message);
  if (content.length > MAX_MESSAGE_BYTES)
    throw new RangeError("The message is too long for a push service.");

  const browserKey = Buffer.from(p256dh, "base64url");
  const senderKey = sender.getPublicKey();
  // Throws for a key that is not on the curve.
  const shared = sender.computeSecret(browserKey);
  const secret = derive(
    shared,
    Buffer.from(auth, "base64url"),
    Buffer.concat([Buffer.from("WebPush: info\0"), browserKey, senderKey]),
    32,
  );
  const key = derive(secret, salt, "Content-Encoding: aes128gcm\0", 16);
  const nonce = derive(secret, salt, "Content-Encoding: nonce\0", 12);

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(RECORD_BYTES);
  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  return Buffer.concat([
    salt,
    recordSize,
    Buffer.of(senderKey.length),
    senderKey,
    cipher.update(content),
    cipher.update(END),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

const derive = (
  secret: Buffer,
  salt: Buffer,
  info: string | Buffer,
  length: number,
): Buffer => Buffer.from(hkdfSync("sha256", secret, salt, info, length));
