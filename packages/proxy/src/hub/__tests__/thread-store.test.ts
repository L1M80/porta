import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadEvent } from "../../contract/index.js";
import { picture } from "../../testing/pictures.js";
import { ThreadStore } from "../thread-store.js";

vi.mock("node:fs", async (load) => {
  const fs = await load<typeof import("node:fs")>();
  return { ...fs, writeSync: vi.fn(fs.writeSync) };
});

const ID = "th_0123456789abcdef";

let folder: string;
let store: ThreadStore;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "porta-store-"));
  store = new ThreadStore(folder);
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

const event = (seq: number): ThreadEvent => ({
  type: "messages.shared",
  participantId: "p_1",
  messageIds: [`m_${seq}`],
  seq,
  at: "2026-01-01T00:00:00.000Z",
});

/** The next write stores half of its data, then the disk is full. */
function fillDisk(): void {
  vi.mocked(writeSync).mockImplementationOnce((descriptor, data) => {
    const bytes = Buffer.from(data);
    appendFileSync(descriptor, bytes.subarray(0, bytes.length / 2));
    throw Object.assign(new Error("ENOSPC: no space left on device"), {
      code: "ENOSPC",
    });
  });
}

describe("ThreadStore", () => {
  it("goes on after a full disk without a trace of the failed write", () => {
    store.append(ID, [event(1), event(2)]);
    const before = readFileSync(join(folder, ID, "events.jsonl"), "utf8");
    fillDisk();
    expect(() => store.append(ID, [event(3)])).toThrow("ENOSPC");
    expect(readFileSync(join(folder, ID, "events.jsonl"), "utf8")).toBe(before);

    store.append(ID, [event(3)]);
    expect(new ThreadStore(folder).read(ID)).toEqual([
      event(1),
      event(2),
      event(3),
    ]);
  });

  it("refuses to continue what somebody else has written to", () => {
    store.append(ID, [event(1)]);
    const other = new ThreadStore(folder);
    other.read(ID);
    other.append(ID, [event(2)]);
    expect(() => store.append(ID, [event(2)])).toThrow("Restart Porta");
    expect(new ThreadStore(folder).read(ID)).toEqual([event(1), event(2)]);
  });

  it("leaves no half of a thread behind when it could not create one", () => {
    fillDisk();
    expect(() => store.append(ID, [event(1)])).toThrow("ENOSPC");
    expect(new ThreadStore(folder).read(ID)).toEqual([]);
  });

  it("keeps no half of a picture when the disk is full", () => {
    const plan = picture("plan");
    fillDisk();
    expect(() => store.saveImage(ID, plan, "png")).toThrow("ENOSPC");
    expect(readdirSync(join(folder, ID, "images"))).toEqual([]);

    const id = store.saveImage(ID, plan, "png");
    expect(new ThreadStore(folder).readImage(ID, id)).toEqual(plan);
  });

  // Windows has no such rights.
  it.skipIf(process.platform === "win32")(
    "lets nobody else on the computer look at pictures",
    () => {
      const id = store.saveImage(ID, picture("plan"), "png");
      const images = join(folder, ID, "images");
      expect(statSync(images).mode & 0o777).toBe(0o700);
      expect(statSync(join(images, id)).mode & 0o777).toBe(0o600);
    },
  );
});
