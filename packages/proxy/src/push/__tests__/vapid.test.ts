import { createPublicKey, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newPrivateKey, Vapid } from "../vapid.js";

const HOUR = 60 * 60 * 1_000;

/** RFC 8292, section 2.4. */
const EXAMPLE = {
  token:
    "eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL3B1c2guZXhhbXBsZS5uZXQiLCJleHAiOjE0NTM1MjM3NjgsInN1YiI6Im1haWx0bzpwdXNoQGV4YW1wbGUuY29tIn0.i3CYb7t4xfxCDquptFOepC9GAu_HLGkMlMuCGSK2rpiUfnK9ojFwDXb1JrErtmysazNjjvW2L9OkSSHzvoD1oA",
  publicKey:
    "BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs",
};

const parse = (part: string) =>
  JSON.parse(Buffer.from(part, "base64url").toString());

/** Checks a token the way a push service does. */
function open(token: string, publicKey: string) {
  const [header, claims, signature] = token.split(".");
  const point = Buffer.from(publicKey, "base64url");
  expect([point.length, point[0]]).toEqual([65, 4]);
  const key = createPublicKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33).toString("base64url"),
    },
  });
  const isValid = verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  return { isValid, header: parse(header), claims: parse(claims) };
}

function read(authorization: string) {
  const [, token, publicKey] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(
    authorization,
  )!;
  return { token, publicKey, ...open(token, publicKey) };
}

describe("Vapid", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2027-01-02T03:04:05.678Z");
  });
  afterEach(() => void vi.useRealTimers());

  it("is checked by a push service that accepts the example in RFC 8292", () => {
    const { token, publicKey } = EXAMPLE;
    const { isValid, header, claims } = open(token, publicKey);
    expect(isValid).toBe(true);
    expect(header).toEqual({ typ: "JWT", alg: "ES256" });
    expect(claims.aud).toBe("https://push.example.net");
    const other = new Vapid(newPrivateKey()).publicKey;
    expect(open(token, other).isValid).toBe(false);
  });

  it("signs who sends the message, to whom, and until when", () => {
    const vapid = new Vapid(newPrivateKey());
    const sent = read(vapid.authorize("https://web.push.apple.com/QOne?x=1"));
    expect(sent).toMatchObject({
      isValid: true,
      publicKey: vapid.publicKey,
      header: { typ: "JWT", alg: "ES256" },
      claims: {
        aud: "https://web.push.apple.com",
        exp: Date.parse("2027-01-02T15:04:05Z") / 1_000,
        sub: "https://github.com/L1M80/porta",
      },
    });
  });

  it("has the same public key after a restart", () => {
    const privateKey = newPrivateKey();
    expect(privateKey).toMatch(/^[\w-]{43}$/);
    const { publicKey } = new Vapid(privateKey);
    expect(new Vapid(privateKey).publicKey).toBe(publicKey);
    expect(new Vapid(newPrivateKey()).publicKey).not.toBe(publicKey);
  });

  it("uses a token for hours, but only for one push service", () => {
    const vapid = new Vapid(newPrivateKey());
    const apple = () =>
      read(vapid.authorize("https://web.push.apple.com/QOne"));
    const first = apple().token;
    const google = read(vapid.authorize("https://fcm.googleapis.com/wp/a"));
    expect(google.claims.aud).toBe("https://fcm.googleapis.com");

    vi.setSystemTime(Date.now() + 5 * HOUR);
    expect(apple().token).toBe(first);
    vi.setSystemTime(Date.now() + HOUR);
    const next = apple();
    expect(next.token).not.toBe(first);
    expect(next.claims.exp * 1_000).toBeGreaterThan(Date.now() + 11 * HOUR);
  });

  it("makes a new token when the clock was wrong before", () => {
    const vapid = new Vapid(newPrivateKey());
    vapid.authorize("https://web.push.apple.com/QOne");
    vi.setSystemTime("2026-12-27T10:00:00Z");
    const { claims } = read(vapid.authorize("https://web.push.apple.com/QOne"));
    expect(claims.exp).toBe(Date.parse("2026-12-27T22:00:00Z") / 1_000);
  });
});
