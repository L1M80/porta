/** /api/sessions: the sessions of every agent, on every connected machine. */

import { Hono } from "hono";
import type {
  AgentRef,
  NativeSession,
  SessionsResponse,
} from "../contract/index.js";
import type { AgentDirectory } from "../environments/types.js";
import { readableTitle } from "../hub/prompt.js";
import type { ThreadHub } from "../hub/thread-hub.js";
import { withTimeout } from "../with-timeout.js";
import { handleHubError, readNumber } from "./guard.js";

/** Searching the text of many sessions can take a while. */
const LIST_TIMEOUT_MS = 15_000;

export function sessionRoutes(agents: AgentDirectory, hub: ThreadHub): Hono {
  const app = new Hono();
  app.onError(handleHubError);

  app.get("/", async (c) => {
    const { environment, agent, project, q } = c.req.query();
    const limit = readNumber(c, "limit", { fallback: 100, min: 1, max: 500 });
    const query = {
      project: project || undefined,
      text: q?.trim() || undefined,
      limit,
    };

    const problems: SessionsResponse["problems"] = [];
    let truncated = false;
    const listOf = async (ref: AgentRef): Promise<NativeSession[]> => {
      try {
        const page = await withTimeout(
          agents.find(ref)!.listSessions(query),
          LIST_TIMEOUT_MS,
        );
        truncated ||= page.truncated;
        return page.sessions.map((session) => ({
          ...session,
          ...ref,
          title: readableTitle(session.title),
          threadId: hub.threadFor({
            ...ref,
            nativeSessionId: session.nativeSessionId,
          }),
        }));
      } catch (err) {
        problems.push({ ...ref, message: (err as Error).message });
        return [];
      }
    };

    const lists = (await agents.list())
      .filter(({ id }) => !environment || id === environment)
      .flatMap(({ id: environmentId, name, connected, agents: known }) =>
        known
          .filter(({ adapterId }) => !agent || adapterId === agent)
          .map(async (info) => {
            const ref = { environmentId, adapterId: info.adapterId };
            if (!connected) {
              problems.push({ ...ref, message: `${name} is not connected.` });
              return [];
            }
            if (info.state === "ready") return listOf(ref);
            // An agent that is not installed or not running has no sessions to
            // offer. The list of environments says why, but whoever searches
            // has to know that something can be missing.
            if (query.text) {
              const message = info.detail ?? `${info.name} is not available.`;
              problems.push({ ...ref, message });
            }
            return [];
          }),
      );
    const sessions = (await Promise.all(lists))
      .flat()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const response: SessionsResponse = {
      sessions: sessions.slice(0, limit),
      problems,
      truncated: truncated || sessions.length > limit,
    };
    return c.json(response);
  });

  return app;
}
