/** A browser that has subscribed, with the keys that never leave it. */

import {
  createDecipheriv,
  createECDH,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import type { WebSocket } from "ws";
import type { PresenceFrame, SubscribeRequest } from "../contract/index.js";

const POINT_BYTES = 65;
const TAG_BYTES = 16;

export class FakeBrowser {
  readonly subscription: SubscribeRequest;
  private readonly privateKey: Buffer;
  private readonly auth = randomBytes(16);

  constructor(change: Partial<SubscribeRequest> = {}) {
    const pair = createECDH("prime256v1");
    const p256dh = pair.generateKeys("base64url");
    this.privateKey = pair.getPrivateKey();
    this.subscription = {
      endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
      keys: { p256dh, auth: this.auth.toString("base64url") },
      page: "https://porta.example/",
      ...change,
    };
  }

  read(body: Buffer): string {
    return decrypt(body, this.privateKey, this.auth);
  }

  /**
   * Somebody looks at its page with this WebSocket, which says so whenever Porta
   * asks. The returned function is how they look away.
   */
  showPage(ws: WebSocket): () => void {
    let { endpoint }: Pick<PresenceFrame, "endpoint"> = this.subscription;
    const report = () => {
      const frame: PresenceFrame = { type: "presence", endpoint };
      ws.send(JSON.stringify(frame));
    };
    ws.on("message", (data) => {
      if (JSON.parse(String(data)).type === "presence") report();
    });
    report();
    return () => {
      endpoint = null;
      report();
    };
  }
}

/** Reads a message the way RFC 8291 tells the browser to. */
export function decrypt(
  body: Buffer,
  privateKey: Buffer,
  auth: Buffer,
): string {
  const [salt, recordSize] = [body.subarray(0, 16), body.readUInt32BE(16)];
  const record = body.subarray(21 + POINT_BYTES);
  if (body[20] !== POINT_BYTES) throw new Error("There is no key.");
  if (record.length > recordSize) throw new Error("There are more records.");

  const senderKey = body.subarray(21, 21 + POINT_BYTES);
  const pair = createECDH("prime256v1");
  pair.setPrivateKey(privateKey);
  const derive = (
    secret: Buffer,
    salt: Buffer,
    info: (string | Buffer)[],
    length: number,
  ) => {
    const context = Buffer.concat(info.map((part) => Buffer.from(part)));
    return Buffer.from(hkdfSync("sha256", secret, salt, context, length));
  };
  const secret = derive(
    pair.computeSecret(senderKey),
    auth,
    ["WebPush: info\0", pair.getPublicKey(), senderKey],
    32,
  );
  const key = derive(secret, salt, ["Content-Encoding: aes128gcm\0"], 16);
  const nonce = derive(secret, salt, ["Content-Encoding: nonce\0"], 12);

  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(record.subarray(-TAG_BYTES));
  const content = Buffer.concat([
    decipher.update(record.subarray(0, -TAG_BYTES)),
    decipher.final(),
  ]);
  if (content.at(-1) !== 2) throw new Error("The last record is missing.");
  return content.subarray(0, -1).toString();
}
