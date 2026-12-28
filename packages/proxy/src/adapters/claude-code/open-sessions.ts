/**
 * The sessions that are open right now. Every Claude Code process keeps a
 * file about itself in `<config folder>/sessions`.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import { uptime } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { hasAliveSignal } from "../../platform/shared.js";
import { asNumber, asText, parseLine, type Json } from "./json.js";

/** How long a busy machine can hold up a program that writes a short file. */
const WRITING_MS = 1_000;

export interface OpenSession {
  sessionId: string;
  pid: number;
  activity: "idle" | "running" | "unknown";
  /** In milliseconds. Zero when nobody knows. */
  startedAt: number;
  /** A run that Porta or another program started, not a window. */
  isHeadless: boolean;
}

/** For what Claude Code notes about a process, and in each message of a session. */
export const isHeadless = ({ entrypoint }: Json): boolean =>
  entrypoint === "sdk-cli";

export async function readOpenSessions(
  configDir: string,
): Promise<OpenSession[]> {
  const folder = join(configDir, "sessions");
  const names = await readdir(folder).catch(() => []);
  // Files with other names hold keys. Porta must not open them.
  const files = names.filter((name) => /^\d+\.json$/.test(name));
  const sessions = await Promise.all(
    files.map((name) =>
      readOpenSession(join(folder, name), Number.parseInt(name, 10)),
    ),
  );
  return sessions.filter((session) => session !== undefined);
}

async function readOpenSession(
  file: string,
  pid: number,
): Promise<OpenSession | undefined> {
  if (!hasAliveSignal(pid)) return undefined;
  const entry = await readEntry(file);
  const sessionId = asText(entry?.sessionId);
  if (!entry || !sessionId || !(await isRunning(pid, entry))) return undefined;
  const status = asText(entry.status);
  return {
    sessionId,
    pid,
    // "waiting" means that a dialog is open in the middle of a turn.
    activity:
      status === "" ? "unknown" : status === "idle" ? "idle" : "running",
    startedAt: asNumber(entry.startedAt),
    isHeadless: isHeadless(entry),
  };
}

/**
 * Claude Code writes its file in place, so a reader can meet half of it. A
 * session that seems closed for a moment would let Porta write into it.
 */
async function readEntry(file: string): Promise<Json | undefined> {
  const start = performance.now();
  for (;;) {
    const text = await readFile(file, "utf8").catch(() => undefined);
    const entry = text === undefined ? undefined : parseLine(text);
    if (entry || text === undefined) return entry;
    // Nobody is going to finish an old one, for example after a crash.
    const { mtimeMs } = await stat(file).catch(() => ({ mtimeMs: 0 }));
    const patience = Date.now() - mtimeMs < WRITING_MS ? WRITING_MS : 50;
    if (performance.now() - start > patience) return undefined;
    await sleep(10);
  }
}

/** The file stays behind when a process is killed, and its ID is used again. */
async function isRunning(
  pid: number,
  { procStart, startedAt }: Json,
): Promise<boolean> {
  if (process.platform === "linux" && procStart) {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
    // The second field is a name in brackets, which can contain spaces.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fields[19] === procStart;
  }
  const bootedAt = Date.now() - uptime() * 1000;
  return typeof startedAt !== "number" || startedAt > bootedAt;
}
