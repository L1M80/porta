import { describe, expect, it } from "vitest";
import { FakeBrowser } from "../../testing/fake-browser.js";
import { subscription } from "../subscription.js";

const { subscription: valid } = new FakeBrowser();
const { keys } = valid;

const read = (change: object) => subscription({ ...valid, ...change }, "");

describe("a subscription", () => {
  it("is kept without what Porta does not need", () => {
    expect(read({ expirationTime: null })).toEqual(valid);
  });

  it.each([
    "https://web.push.apple.com/QGuQyavXutnMH",
    "https://fcm.googleapis.com/fcm/send/dpH5lCsTSSM:APA91bHqjZxM0VImWWqDRN7U0a3AycjUf4O",
    "https://jmt17.google.com/fcm/send/dpH5lCsTSSM:APA91b",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABj",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAC%2bfgHr",
  ])("can be at %s", (endpoint) => {
    expect(read({ endpoint }).endpoint).toBe(endpoint);
  });

  it.each([
    ["another website", "https://porta.example/push"],
    ["this computer", "https://127.0.0.1/fcm/send/a"],
    ["a name that only ends alike", "https://evilpush.apple.com/a"],
    ["a name that only begins alike", "https://fcm.googleapis.com.evil.net/a"],
    ["a service that is only the name", "https://push.apple.com@evil.net/a"],
    ["somebody else's name in front", "https://me@web.push.apple.com/a"],
    ["another port", "https://web.push.apple.com:8443/a"],
    ["an open connection", "http://web.push.apple.com/a"],
    ["a file", "file:///etc/passwd"],
    ["a very long address", `https://web.push.apple.com/${"a".repeat(2_000)}`],
    ["no address", "web.push.apple.com"],
    ["no text", 7],
    ["nothing", undefined],
  ])("cannot be at %s", (_case, endpoint) => {
    expect(() => read({ endpoint })).toThrow(
      "endpoint must be an address of a known push service",
    );
  });

  it("needs a key that is a point on the curve", () => {
    const withKey = (p256dh: unknown) => () =>
      read({ keys: { ...keys, p256dh } });
    const offTheCurve = Buffer.concat([Buffer.of(4), Buffer.alloc(64, 1)]);
    expect(withKey(keys.p256dh)).not.toThrow();
    for (const p256dh of [
      offTheCurve.toString("base64url"),
      keys.p256dh.slice(1),
      `${keys.p256dh}A`,
      "",
      undefined,
    ])
      expect(withKey(p256dh)).toThrow("keys.p256dh must be a public key");
  });

  it("needs a secret of the right size", () => {
    for (const auth of [keys.auth.slice(1), `${keys.auth}A`, undefined])
      expect(() => read({ keys: { ...keys, auth } })).toThrow(
        "keys.auth must be a secret of 16 bytes",
      );
  });

  it.each([
    "https://porta.example/",
    "https://porta.example/tools/porta/",
    "https://porta.example/%E3%83%9D/",
    "http://localhost:5173/",
  ])("can lead to %s", (page) => {
    expect(read({ page }).page).toBe(page);
  });

  it.each([
    "https://porta.example/porta",
    "https://porta.example/?next=/",
    "https://porta.example/#/",
    "https://me@porta.example/",
    // It would be stored in another form, and that one could be too long.
    "https://porta.example/ポルタ/",
    "HTTPS://porta.example/",
    "javascript:alert(1)//",
    "/",
    undefined,
  ])("cannot lead to %s", (page) => {
    expect(() => read({ page })).toThrow(
      'page must be a web address that ends with "/"',
    );
  });

  it("leads to a page whose address leaves room for the notification", () => {
    const page = `https://porta.example/${"a".repeat(477)}/`;
    expect(read({ page }).page).toHaveLength(500);
    expect(() => read({ page: `${page}a/` })).toThrow("page must be");
  });
});
