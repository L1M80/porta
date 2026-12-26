/**
 * Threads on disk.
 *
 *   <folder>/<threadId>/events.jsonl      the shared transcript, append-only
 *   <folder>/<threadId>/runs/<runId>.jsonl  what an agent did during one run
 *   <folder>/<threadId>/images/<hash>.png   a picture of one or more messages
 *
 * The first line of `events.jsonl` names the format. Every other line is a list
 * of events that belong together. They reach clients only after they are on
 * disk, so a line that was cut off by a crash was never seen by anyone and can
 * be dropped.
 */

import { createHash } from "node:crypto";
import {
  accessSync,
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { RunActivity, ThreadEvent } from "../contract/index.js";

const FORMAT = "porta-thread";
const FORMAT_VERSION = 1;
const THREAD_ID = /^th_[a-z0-9]{8,64}$/;
const RUN_ID = /^run_[a-z0-9-]{8,64}$/;
const IMAGE_ID = /^[a-f0-9]{32}\.[a-z]{3,4}$/;

/** The file is not what this version of Porta wrote. It must stay as it is. */
export class DamagedThreadError extends Error {}

const repairOrMove = (threadId: string) =>
  `Repair this file, or move the folder ${threadId} to another place. Then restart Porta.`;

export class ThreadStore {
  private readonly folder: string;
  /** Bytes of each file that are known to be complete. */
  private readonly sizes = new Map<string, number>();

  constructor(folder: string) {
    this.folder = folder;
  }

  list(): string[] {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    return readdirSync(this.folder).filter((name) => THREAD_ID.test(name));
  }

  /** Throws `DamagedThreadError` when the transcript cannot be trusted. */
  read(threadId: string): ThreadEvent[] {
    const file = this.eventsFile(threadId);
    const bytes = readFileSync(file);
    const complete = bytes.lastIndexOf(0x0a) + 1;
    if (complete === 0) return []; // A crash cut off the very first write.
    const [header, ...lines] = bytes
      .subarray(0, complete)
      .toString("utf8")
      .split("\n")
      .slice(0, -1);

    const format = parse(header) as
      { format?: string; version?: number } | undefined;
    if (format?.format !== FORMAT) {
      throw new DamagedThreadError(
        `${file} is not a Porta thread. ${repairOrMove(threadId)}`,
      );
    }
    if (format.version !== FORMAT_VERSION) {
      throw new DamagedThreadError(
        `${file} was written by a newer version of Porta. Update Porta to open it.`,
      );
    }
    const events: ThreadEvent[] = [];
    lines.forEach((line, index) => {
      const batch = parse(line) as ThreadEvent[] | undefined;
      const fits =
        Array.isArray(batch) &&
        batch.every((event, at) => event?.seq === events.length + at + 1);
      if (!fits) {
        throw new DamagedThreadError(
          `${file} is damaged at line ${index + 2}. ${repairOrMove(threadId)}`,
        );
      }
      events.push(...batch);
    });

    if (complete < bytes.length) {
      console.warn(`[threads] dropped an incomplete last line of ${threadId}`);
      truncateSync(file, complete);
    }
    this.sizes.set(threadId, complete);
    return events;
  }

  /** Adds events that belong together. A crash keeps all of them or none. */
  append(threadId: string, events: ThreadEvent[]): void {
    const file = this.eventsFile(threadId);
    let size = this.sizes.get(threadId);
    let text = `${JSON.stringify(events)}\n`;
    if (size === undefined) {
      if (events[0]?.seq !== 1)
        throw new Error(`Thread ${threadId} was not loaded.`);
      mkdirSync(join(this.folder, threadId), { recursive: true, mode: 0o700 });
      text = `${JSON.stringify({ format: FORMAT, version: FORMAT_VERSION })}\n${text}`;
      size = 0;
    }

    const data = Buffer.from(text);
    // "ax" refuses to continue a file that this process has not read.
    const descriptor = openSync(file, size === 0 ? "ax" : "a", 0o600);
    try {
      // Two servers would give different events the same number.
      if (fstatSync(descriptor).size !== size)
        throw new Error(`Something else changed ${file}. Restart Porta.`);
      this.write(descriptor, data, () => truncateSync(file, size));
    } finally {
      closeSync(descriptor);
    }
    this.sizes.set(threadId, size + data.length);
  }

  private write(descriptor: number, data: Buffer, undo: () => void): void {
    try {
      let written = 0;
      while (written < data.length)
        written += writeSync(descriptor, data, written);
      fsyncSync(descriptor);
    } catch (err) {
      // A full disk can leave half a line behind. The next one must not be
      // glued to it.
      undo();
      throw err;
    }
  }

  delete(threadId: string): void {
    this.assertThreadId(threadId);
    rmSync(join(this.folder, threadId), { recursive: true, force: true });
    this.sizes.delete(threadId);
  }

  // ── Pictures ──

  /**
   * Returns the ID of the picture, which is made from its content. So a message
   * that is sent again finds it here, and needs no second copy.
   */
  saveImage(threadId: string, data: Buffer, extension: string): string {
    const hash = createHash("sha256").update(data).digest("hex");
    const id = `${hash.slice(0, 32)}.${extension}`;
    const file = this.imageFile(threadId, id);
    if (existsSync(file)) return id;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    // It gets its name when it is complete, so a crash leaves no half of it.
    const unfinished = `${file}.tmp`;
    const descriptor = openSync(unfinished, "w", 0o600);
    try {
      this.write(descriptor, data, () => rmSync(unfinished, { force: true }));
    } finally {
      closeSync(descriptor);
    }
    renameSync(unfinished, file);
    return id;
  }

  /** Whether a picture is still there, and can be read. */
  hasImage(threadId: string, imageId: string): boolean {
    try {
      accessSync(this.imageFile(threadId, imageId), constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  /** Undefined when the thread has no such picture, or nobody can read it. */
  readImage(threadId: string, imageId: string): Buffer | undefined {
    if (!IMAGE_ID.test(imageId)) return undefined;
    try {
      return readFileSync(this.imageFile(threadId, imageId));
    } catch {
      return undefined;
    }
  }

  // ── Activity ──
  // Kept apart so that opening a thread stays fast. Losing the last lines in a
  // crash is acceptable: the agent's own session has the full record.

  appendActivity(
    threadId: string,
    runId: string,
    activity: RunActivity[],
  ): void {
    if (activity.length === 0) return;
    const file = this.activityFile(threadId, runId);
    mkdirSync(join(this.folder, threadId, "runs"), {
      recursive: true,
      mode: 0o700,
    });
    appendFileSync(
      file,
      activity.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
      {
        mode: 0o600,
      },
    );
  }

  readActivity(threadId: string, runId: string): RunActivity[] {
    const file = this.activityFile(threadId, runId);
    if (!statSync(file, { throwIfNoEntry: false })) return [];
    const latest = new Map<string, RunActivity>();
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const activity = parse(line) as RunActivity | undefined;
      if (activity?.id) latest.set(activity.id, activity);
    }
    return [...latest.values()];
  }

  private eventsFile(threadId: string): string {
    this.assertThreadId(threadId);
    return join(this.folder, threadId, "events.jsonl");
  }

  private activityFile(threadId: string, runId: string): string {
    this.assertThreadId(threadId);
    if (!RUN_ID.test(runId)) throw new Error(`Invalid run ID: ${runId}`);
    return join(this.folder, threadId, "runs", `${runId}.jsonl`);
  }

  private imageFile(threadId: string, imageId: string): string {
    this.assertThreadId(threadId);
    return join(this.folder, threadId, "images", imageId);
  }

  /** IDs become folder names, so nothing else may pass. */
  private assertThreadId(threadId: string): void {
    if (!THREAD_ID.test(threadId))
      throw new Error(`Invalid thread ID: ${threadId}`);
  }
}

function parse(line: string | undefined): unknown {
  if (!line) return undefined;
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
