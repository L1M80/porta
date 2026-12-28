import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataLock } from "../data-lock.js";

let folder: string;
let file: string;
const locks: DataLock[] = [];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "porta-lock-"));
  file = join(folder, "data", "server.lock");
});

afterEach(() => {
  for (const lock of locks.splice(0)) lock.release();
  vi.useRealTimers();
  rmSync(folder, { recursive: true, force: true });
});

function lock(): DataLock {
  const created = new DataLock(file);
  locks.push(created);
  return created;
}

/** A lock left behind by a process, with its last sign of life. */
function leaveLock(
  owner: { pid: number; host?: string },
  secondsAgo = 0,
): void {
  lock().acquire(() => {});
  writeFileSync(
    file,
    JSON.stringify({ host: hostname(), token: "other", ...owner }),
  );
  const then = new Date(Date.now() - secondsAgo * 1_000);
  utimesSync(file, then, then);
}

/** The ID of a process that has already ended. */
const endedPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

describe("DataLock", () => {
  it("lets one holder in and the next one after its release", () => {
    const first = lock();
    const second = lock();
    expect(first.acquire(() => {})).toBe(true);
    expect(second.acquire(() => {})).toBe(false);
    first.release();
    expect(existsSync(file)).toBe(false);
    expect(second.acquire(() => {})).toBe(true);
  });

  it("does not remove a lock that belongs to somebody else", () => {
    expect(lock().acquire(() => {})).toBe(true);
    lock().release();
    expect(existsSync(file)).toBe(true);
  });

  it("takes over at once when the owner has crashed", () => {
    leaveLock({ pid: endedPid() });
    expect(lock().acquire(() => {})).toBe(true);
  });

  it("takes over when a restarted container reuses the process ID", () => {
    leaveLock({ pid: process.pid });
    expect(lock().acquire(() => {})).toBe(true);
  });

  it("respects a live process and another machine", () => {
    leaveLock({ pid: process.ppid });
    expect(lock().acquire(() => {})).toBe(false);
    leaveLock({ pid: endedPid(), host: "another-machine" });
    expect(lock().acquire(() => {})).toBe(false);
  });

  it("takes over when there was no sign of life for a while", () => {
    leaveLock({ pid: process.ppid, host: "another-machine" }, 60);
    expect(lock().acquire(() => {})).toBe(true);
  });

  describe("whose owner seems to run", () => {
    // The parent of this process runs, but does not touch the lock.
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "performance"] }));

    /** Tries like a server that waits for the folder. */
    function wait(waiting: DataLock, seconds: number): boolean {
      for (let passed = 0; passed < seconds; passed += 5) {
        vi.advanceTimersByTime(5_000);
        if (waiting.acquire(() => {})) return true;
      }
      return false;
    }

    it("is taken over when that turns out to be another program", () => {
      leaveLock({ pid: process.ppid }, 3_600);
      const waiting = lock();
      expect(waiting.acquire(() => {})).toBe(false);
      expect(wait(waiting, 15)).toBe(false);
      expect(wait(waiting, 5)).toBe(true);
    });

    it("stays with it after the computer slept", () => {
      leaveLock({ pid: process.ppid });
      const waiting = lock();
      expect(wait(waiting, 15)).toBe(false);
      vi.advanceTimersByTime(3_600_000);
      expect(waiting.acquire(() => {})).toBe(false);
      utimesSync(file, new Date(), new Date()); // The owner woke up as well.
      expect(wait(waiting, 15)).toBe(false);
    });
  });

  it("notices when the lock was taken away", () => {
    vi.useFakeTimers();
    const onLost = vi.fn();
    lock().acquire(onLost);
    vi.advanceTimersByTime(30_000);
    expect(onLost).not.toHaveBeenCalled();
    writeFileSync(file, JSON.stringify({ pid: 1, host: "x", token: "thief" }));
    vi.advanceTimersByTime(30_000);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(readFileSync(file, "utf8")).toContain("thief");
  });
});
