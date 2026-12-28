import { createECDH } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, FakeBrowser } from "../../testing/fake-browser.js";
import { encrypt } from "../encryption.js";

const bytes = (value: string) => Buffer.from(value, "base64url");

/** RFC 8291, section 5 and appendix A. */
const EXAMPLE = {
  message: "When I grow up, I want to be a watermelon",
  browserPrivateKey: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  browser: {
    p256dh:
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
  },
  senderPrivateKey: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

describe("encrypt", () => {
  it("gives the result of the example in RFC 8291", () => {
    const sender = createECDH("prime256v1");
    sender.setPrivateKey(bytes(EXAMPLE.senderPrivateKey));
    const body = encrypt(EXAMPLE.message, EXAMPLE.browser, {
      sender,
      salt: bytes(EXAMPLE.salt),
    });
    expect(body.toString("base64url")).toBe(EXAMPLE.body);
  });

  it("is checked by a browser that can read the example", () => {
    expect(
      decrypt(
        bytes(EXAMPLE.body),
        bytes(EXAMPLE.browserPrivateKey),
        bytes(EXAMPLE.browser.auth),
      ),
    ).toBe(EXAMPLE.message);
  });

  it("can be read by the browser that it is for, and by no other", () => {
    const browser = new FakeBrowser();
    const message = "Codex braucht eine Antwort: テストを実行しますか？ ✅";
    const body = encrypt(message, browser.subscription.keys);
    expect(browser.read(body)).toBe(message);
    expect(() => new FakeBrowser().read(body)).toThrow();
  });

  it("uses a new key and a new salt each time", () => {
    const browser = new FakeBrowser();
    const [first, second] = [1, 2].map(() =>
      encrypt("Same", browser.subscription.keys),
    );
    expect(first.subarray(0, 16)).not.toEqual(second.subarray(0, 16));
    expect(first.subarray(21, 86)).not.toEqual(second.subarray(21, 86));
  });

  it("takes as much as every push service does", () => {
    const browser = new FakeBrowser();
    const longest = "ä".repeat(3_992 / 2) + "x";
    const body = encrypt(longest, browser.subscription.keys);
    expect(body).toHaveLength(4_096);
    expect(browser.read(body)).toBe(longest);
    expect(() => encrypt(`${longest}x`, browser.subscription.keys)).toThrow(
      "too long",
    );
  });

  it("refuses a key that is not on the curve", () => {
    const { auth } = new FakeBrowser().subscription.keys;
    const p256dh = Buffer.concat([Buffer.of(4), Buffer.alloc(64, 1)]);
    expect(() =>
      encrypt("Hello", { p256dh: p256dh.toString("base64url"), auth }),
    ).toThrow();
  });
});
