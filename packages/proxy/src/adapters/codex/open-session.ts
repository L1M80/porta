/** Opens a session of Codex to go on with it. */

import { setTimeout as delay } from "node:timers/promises";
import { toRunError, type RunRequest } from "../types.js";
import type { CodexConnection } from "./connection.js";
import type { OpenedThread } from "./protocol.js";

/**
 * Otherwise the shared server keeps a session for half an hour after its last
 * client left, and no client with a server of its own can use it until then.
 */
export const RELEASE_AT_ONCE = { config: { thread_unload_delay_secs: 0 } };

/** How long the shared server may take to close a session. */
const RELEASE_MS = 2_000;

/**
 * Leaves the settings to `turn/start`. A new session with a writable sandbox
 * would make Codex trust the folder for good, and an existing one would no
 * longer tell which settings it had.
 */
export async function openSession(
  codex: CodexConnection,
  request: Pick<RunRequest, "nativeSessionId" | "copy" | "cwd">,
): Promise<OpenedThread> {
  const { nativeSessionId: threadId, copy, cwd } = request;
  const params = {
    ...(codex.shared ? RELEASE_AT_ONCE : {}),
    ...(threadId ? { threadId, excludeTurns: true } : { cwd }),
  };
  const method = copy ? "thread/fork" : "thread/resume";
  const giveUpAt = Date.now() + RELEASE_MS;
  for (;;) {
    try {
      return await codex.request(threadId ? method : "thread/start", params);
    } catch (err) {
      const isClosing = /is closing; retry/.test(toRunError(err).message);
      if (!isClosing || Date.now() > giveUpAt) throw err;
    }
    await delay(50);
  }
}
