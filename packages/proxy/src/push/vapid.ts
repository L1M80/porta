/**
 * Proves to a push service that a message comes from this server: RFC 8292,
 * known as VAPID. A browser subscribes for the server's public key, and nobody
 * else can send anything to it then.
 */

import {
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";

/** Where the operator of a push service can turn to. */
const CONTACT = "https://github.com/L1M80/porta";
/** The services take at most 24 hours. */
const VALID_SECONDS = 12 * 60 * 60;
/** Apple refuses who makes a new token more often than once per hour. */
const REUSE_SECONDS = 6 * 60 * 60;

const toBase64Url = (data: string | Buffer) =>
  Buffer.from(data).toString("base64url");

/** 32 bytes in base64url. */
export function newPrivateKey(): string {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return privateKey.export({ format: "jwk" }).d!;
}

export class Vapid {
  /** The form in which the browser and the push service want it. */
  readonly publicKey: string;
  readonly privateKey: string;
  private readonly signingKey: KeyObject;
  private readonly tokens = new Map<string, { token: string; at: number }>();

  constructor(privateKey: string) {
    const pair = createECDH("prime256v1");
    pair.setPrivateKey(privateKey, "base64url");
    const point = pair.getPublicKey();
    this.privateKey = privateKey;
    this.publicKey = toBase64Url(point);
    this.signingKey = createPrivateKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        d: privateKey,
        x: toBase64Url(point.subarray(1, 33)),
        y: toBase64Url(point.subarray(33)),
      },
    });
  }

  /** The header `Authorization` for a request to this address. */
  authorize(endpoint: string): string {
    const { origin } = new URL(endpoint);
    const now = Math.floor(Date.now() / 1_000);
    let known = this.tokens.get(origin);
    if (!known || Math.abs(now - known.at) >= REUSE_SECONDS) {
      known = { token: this.tokenFor(origin, now), at: now };
      this.tokens.set(origin, known);
    }
    return `vapid t=${known.token}, k=${this.publicKey}`;
  }

  private tokenFor(origin: string, now: number): string {
    const claims = { aud: origin, exp: now + VALID_SECONDS, sub: CONTACT };
    const content = [{ typ: "JWT", alg: "ES256" }, claims]
      .map((part) => toBase64Url(JSON.stringify(part)))
      .join(".");
    const signature = sign("sha256", Buffer.from(content), {
      key: this.signingKey,
      dsaEncoding: "ieee-p1363",
    });
    return `${content}.${toBase64Url(signature)}`;
  }
}
