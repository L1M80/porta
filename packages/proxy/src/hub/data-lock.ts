/**
 * Makes sure that one Porta process writes to a data folder.
 *
 * Two writers would number their events alike and damage every open thread.
 * The lock names its owner and shows a sign of life, so a crashed process or a
 * reused process ID never blocks the next start for long.
 */

import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

const HEARTBEAT_MS = 5_000;
const STALE_MS = 20_000;

interface LockOwner {
  pid: number;
  host: string;
  token: string;
}

/** Tokens held by this process. A container can reuse the same process ID. */
const heldTokens = new Set<string>();

/** Only for owners on this machine. */
function isRunning({ pid, token }: LockOwner): boolean {
  if (pid === process.pid) return heldTokens.has(token);
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class DataLock {
  private readonly file: string;
  private readonly token = randomUUID();
  private timer: ReturnType<typeof setInterval> | undefined;
  /** The last sign of life of a running owner, and how long ago it was. */
  private watched = { changedAt: 0, seenAt: 0, quietMs: 0 };

  constructor(file: string) {
    this.file = file;
  }

  /**
   * Returns false when another live process owns the folder. Then call it again
   * every few seconds. `onLost` runs if the lock is taken away later.
   */
  acquire(onLost: () => void): boolean {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    // The second attempt follows the removal of a stale lock.
    if (!this.create() && !(this.removeStale() && this.create())) return false;

    heldTokens.add(this.token);
    this.timer = setInterval(() => {
      if (this.beat()) return;
      this.stopHeartbeat();
      onLost();
    }, HEARTBEAT_MS);
    this.timer.unref();
    return true;
  }

  get isHeld(): boolean {
    return heldTokens.has(this.token);
  }

  release(): void {
    this.stopHeartbeat();
    if (this.isOwner()) rmSync(this.file, { force: true });
  }

  /** Returns false when the lock belongs to somebody else by now. */
  private beat(): boolean {
    try {
      const owner = JSON.parse(readFileSync(this.file, "utf8")) as LockOwner;
      if (owner.token !== this.token) return false;
      const now = new Date();
      utimesSync(this.file, now, now);
      return true;
    } catch (err) {
      // Anything but a missing file can be a passing problem.
      return (err as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  private stopHeartbeat(): void {
    clearInterval(this.timer);
    heldTokens.delete(this.token);
  }

  private create(): boolean {
    const owner: LockOwner = {
      pid: process.pid,
      host: hostname(),
      token: this.token,
    };
    try {
      writeFileSync(this.file, JSON.stringify(owner), {
        flag: "wx",
        mode: 0o600,
      });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw err;
    }
  }

  private read(file = this.file): LockOwner | undefined {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as LockOwner;
    } catch {
      return undefined;
    }
  }

  private isOwner(): boolean {
    return this.read()?.token === this.token;
  }

  private isStale(owner: LockOwner | undefined, changedAt: number): boolean {
    // Without a readable owner the lock may be in the middle of being written.
    if (owner?.host !== hostname()) return Date.now() - changedAt >= STALE_MS;
    if (!isRunning(owner)) return true;

    // The process may be another program that got the same ID. But after the
    // computer slept, the lock of a healthy owner looks old as well. So only
    // time counts in which it could have given a sign.
    const now = performance.now();
    const { changedAt: before, seenAt, quietMs } = this.watched;
    this.watched = {
      changedAt,
      seenAt: now,
      quietMs:
        changedAt === before
          ? quietMs + Math.min(now - seenAt, HEARTBEAT_MS)
          : 0,
    };
    return this.watched.quietMs >= STALE_MS;
  }

  private removeStale(): boolean {
    const owner = this.read();
    let changedAt: number;
    try {
      changedAt = statSync(this.file).mtimeMs;
    } catch {
      return true; // Released in the meantime.
    }
    if (!this.isStale(owner, changedAt)) return false;

    // Two processes can see the same stale lock. Only one of them can rename
    // it. The check catches a fresh lock that appeared in between.
    const aside = `${this.file}.${this.token}`;
    try {
      renameSync(this.file, aside);
    } catch {
      return true;
    }
    const moved = this.read(aside);
    if (moved?.token !== owner?.token) {
      renameSync(aside, this.file);
      return false;
    }
    rmSync(aside, { force: true });
    return true;
  }
}
