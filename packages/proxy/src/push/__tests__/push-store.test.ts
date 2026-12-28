import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeBrowser } from "../../testing/fake-browser.js";
import { PushStore } from "../push-store.js";

const newSubscription = () => new FakeBrowser().subscription;

describe("PushStore", () => {
  let parent: string;
  let folder: string;
  let file: string;
  let store: PushStore;

  beforeEach(() => {
    parent = mkdtempSync(join(tmpdir(), "porta-push-"));
    folder = join(parent, "data");
    file = join(folder, "push.json");
    store = new PushStore(folder);
  });

  afterEach(() => rmSync(parent, { recursive: true, force: true }));

  it("writes nothing until somebody wants notifications", () => {
    expect(store.list()).toEqual([]);
    store.remove("https://web.push.apple.com/a");
    expect(readdirSync(parent)).toEqual([]);
  });

  it("makes one key and keeps it", () => {
    const key = store.privateKey();
    expect(key).toMatch(/^[\w-]{43}$/);
    store.add(newSubscription());
    expect(store.privateKey()).toBe(key);
    expect(new PushStore(folder).privateKey()).toBe(key);
    expect(readdirSync(folder)).toEqual(["push.json"]);
  });

  it.skipIf(process.platform === "win32")("keeps other users out", () => {
    store.add(newSubscription());
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("knows each browser once, also after a restart", () => {
    const [phone, computer] = [newSubscription(), newSubscription()];
    store.add(phone);
    store.add(computer);
    const { mtimeNs } = statSync(file, { bigint: true });
    store.add(structuredClone(phone));
    expect(statSync(file, { bigint: true }).mtimeNs).toBe(mtimeNs);
    expect(new PushStore(folder).list()).toEqual([phone, computer]);

    store.remove(phone.endpoint);
    store.remove(phone.endpoint);
    expect(new PushStore(folder).list()).toEqual([computer]);
  });

  it("follows a browser that opens Porta somewhere else now", () => {
    const phone = newSubscription();
    store.add(phone);
    const moved = { ...phone, page: "https://porta.example/app/" };
    store.add(moved);
    expect(store.list()).toEqual([moved]);
  });

  it("sees what another server has changed in the same folder", () => {
    const other = new PushStore(folder);
    const [phone, computer] = [newSubscription(), newSubscription()];
    store.add(phone);
    other.add(computer);
    expect(store.list()).toEqual([phone, computer]);
    expect(other.privateKey()).toBe(store.privateKey());
  });

  it("changes nothing when it cannot save", () => {
    const phone = newSubscription();
    store.add(phone);
    mkdirSync(`${file}.tmp`); // Makes every write fail.
    expect(() => store.add(newSubscription())).toThrow();
    expect(() => store.remove(phone.endpoint)).toThrow();
    expect(store.list()).toEqual([phone]);
  });

  it.each([
    ["is cut off", '{"privateKey": "secret'],
    ["has another shape", '{"privateKey": "secret", "subscriptions": []}'],
    ["is empty", ""],
  ])("says why and leaves the file alone when it %s", (_case, content) => {
    mkdirSync(folder);
    writeFileSync(file, content);
    for (const use of [
      () => store.list(),
      () => store.privateKey(),
      () => store.add(newSubscription()),
      () => store.remove("https://web.push.apple.com/a"),
    ]) {
      expect(use).toThrow(`Porta cannot read ${file}: `);
      expect(use).toThrow(
        "delete it and close Porta on every device and open it again",
      );
      expect(use).not.toThrow("secret");
    }
    expect(readFileSync(file, "utf8")).toBe(content);
  });
});
