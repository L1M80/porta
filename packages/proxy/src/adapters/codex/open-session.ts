/** Opens a session of Codex to go on with it. */

import { setTimeout as delay } from "node:timers/promises";
import { MCP_SERVER, type ToolServer } from "../mcp.js";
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
 *
 * `tools` come on top of the user's own servers, and nothing of them is saved.
 * Codex leaves them out when another client has the session open already.
 */
export async function openSession(
  codex: CodexConnection,
  {
    nativeSessionId: threadId,
    cwd,
  }: Pick<RunRequest, "nativeSessionId" | "cwd">,
  tools?: ToolServer,
): Promise<OpenedThread> {
  const config = {
    ...(codex.shared ? RELEASE_AT_ONCE.config : {}),
    ...(tools && {
      [`mcp_servers.${MCP_SERVER}`]: {
        url: tools.url,
        http_headers: tools.headers,
      },
    }),
  };
  const params = {
    ...(codex.shared || tools ? { config } : {}),
    ...(threadId ? { threadId, excludeTurns: true } : { cwd }),
  };
  const method = threadId ? "thread/resume" : "thread/start";
  const giveUpAt = Date.now() + RELEASE_MS;
  for (;;) {
    try {
      return await codex.request(method, params);
    } catch (err) {
      const isClosing = /is closing; retry/.test(toRunError(err).message);
      if (!isClosing || Date.now() > giveUpAt) throw err;
    }
    await delay(50);
  }
}
