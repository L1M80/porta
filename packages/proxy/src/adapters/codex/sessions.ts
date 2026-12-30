/** Reads the sessions that Codex keeps on this machine. */

import { createHash } from "node:crypto";
import { basename, resolve } from "node:path";
import { hasInName } from "../../name-search.js";
import type {
  AdapterSession,
  ReadSessionOptions,
  SessionHistory,
  SessionPage,
  SessionQuery,
  SessionTurn,
} from "../types.js";
import type { CodexConnection } from "./connection.js";
import { countMissing, limitImages } from "../turn-images.js";
import { answerOf, imagesOf, promptIdOf, promptOf } from "./messages.js";
import type { Page, Thread, ThreadItem, Turn } from "./protocol.js";

/** Codex returns no more than this at once. */
const PAGE_SIZE = 100;
/** Sessions to look through for a project name or a title. */
const MAX_SEARCHED = 2_000;
/**
 * Codex records a turn that another process still runs like one that was
 * killed. While it writes, the session changes more often than this.
 */
const WRITING_MS = 120_000;

// ── List and search ──

export async function listSessions(
  codex: CodexConnection,
  { project, text, limit }: SessionQuery,
): Promise<SessionPage> {
  const inProject = projectFilter(project);
  const listParams = {
    sortKey: "updated_at",
    // Reads the index only. Without `sourceKinds`, that leaves out subagents.
    useStateDbOnly: true,
    ...(project && isPath(project) ? { cwd: project } : {}),
  };
  const wanted = text?.trim();
  if (!wanted) {
    const { found, more } = await collect<Thread>(
      codex,
      "thread/list",
      listParams,
      limit,
      project ? inProject : undefined,
    );
    return {
      sessions: found.map((thread) => toSession(thread)),
      truncated: more,
    };
  }

  const [byName, byContent] = await Promise.all([
    collect<Thread>(
      codex,
      "thread/list",
      listParams,
      limit,
      (thread) => inProject(thread) && hasInName(toSession(thread), wanted),
    ),
    // Finds what was said, but not the name that a session was given.
    collect<{ thread: Thread; snippet: string }>(
      codex,
      "thread/search",
      { sortKey: "updated_at", searchTerm: wanted },
      limit,
      ({ thread }) => inProject(thread),
    ),
  ]);
  const sessions = new Map<string, AdapterSession>();
  for (const thread of byName.found) sessions.set(thread.id, toSession(thread));
  for (const { thread, snippet } of byContent.found) {
    sessions.set(thread.id, { ...toSession(thread), snippet });
  }
  const newestFirst = [...sessions.values()].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  return {
    sessions: newestFirst.slice(0, limit),
    truncated: byName.more || byContent.more || newestFirst.length > limit,
  };
}

/** Reads pages until `limit` entries fit. `more` tells that there are others. */
export async function collect<T>(
  codex: CodexConnection,
  method: string,
  params: object,
  limit: number,
  fits?: (entry: T) => boolean,
): Promise<{ found: T[]; more: boolean }> {
  const pageSize = fits ? PAGE_SIZE : Math.min(limit + 1, PAGE_SIZE);
  const found: T[] = [];
  let cursor: string | null = null;
  let searched = 0;
  do {
    const page: Page<T> = await codex.request(method, {
      ...params,
      cursor,
      limit: pageSize,
    });
    found.push(...(fits ? page.data.filter(fits) : page.data));
    searched += page.data.length;
    cursor = page.nextCursor;
  } while (cursor && found.length <= limit && searched < MAX_SEARCHED);
  return {
    found: found.slice(0, limit),
    more: found.length > limit || cursor !== null,
  };
}

function projectFilter(project?: string): (thread: Thread) => boolean {
  if (!project) return () => true;
  if (isPath(project)) return ({ cwd }) => resolve(cwd) === resolve(project);
  return ({ cwd }) => basename(cwd).toLowerCase() === project.toLowerCase();
}

function isPath(project: string): boolean {
  return /[\\/]/.test(project);
}

function toSession(
  thread: Thread,
  activity: AdapterSession["activity"] = "unknown",
): AdapterSession {
  return {
    nativeSessionId: thread.id,
    title: titleOf(thread),
    project: { name: basename(thread.cwd), path: thread.cwd },
    createdAt: isoTime(thread.createdAt),
    updatedAt: isoTime(thread.updatedAt),
    activity,
  };
}

function titleOf({ name, preview }: Thread): string {
  return name?.trim() || preview.trim().split("\n")[0] || "Untitled session";
}

function isoTime(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

// ── Read ──

export async function readSession(
  codex: CodexConnection,
  threadId: string,
  { limit, unlessRevision, withImages = false }: ReadSessionOptions,
): Promise<SessionHistory | null> {
  const [{ thread }, { found: turns, more }] = await Promise.all([
    codex.request<{ thread: Thread }>("thread/read", { threadId }),
    collect<Turn>(
      codex,
      "thread/turns/list",
      { threadId, itemsView: "summary" },
      limit,
    ),
  ]);
  const running = turns.length > 0 && isRunning(turns[0], thread);
  const revision = createHash("sha256")
    // Older turns never change, so the newest one stands for all of them. The
    // time alone is not enough, because it only counts whole seconds.
    .update(
      JSON.stringify([titleOf(thread), thread.updatedAt, running, turns[0]]),
    )
    .digest("hex");
  if (revision === unlessRevision) return null;

  const history = await Promise.all(
    turns.map(async (turn, index) => {
      const items = await withDetails(codex, threadId, turn);
      const { updatedAt } = thread;
      const time = {
        startedAt: turn.startedAt ?? updatedAt,
        // Nobody noted the end of a turn that was killed.
        endedAt: turn.completedAt ?? turns[index - 1]?.startedAt ?? updatedAt,
      };
      return {
        ...toTurn({ ...turn, items }, running && index === 0),
        ...countMissing(await imagesOf(items, withImages ? time : undefined)),
      };
    }),
  );
  return {
    session: toSession(thread, running ? "running" : "idle"),
    turns: limitImages(history.reverse(), withImages),
    truncated: more,
    revision,
  };
}

function isRunning(turn: Turn, thread: Thread): boolean {
  if (turn.status === "inProgress") return true;
  return (
    turn.status === "interrupted" &&
    turn.completedAt === null &&
    Date.now() - thread.updatedAt * 1000 < WRITING_MS
  );
}

/** A turn that another process works on looks as if it was broken off. */
export const hasEnded = ({ status, completedAt }: Turn): boolean =>
  status === "completed" ||
  status === "failed" ||
  (status === "interrupted" && completedAt !== null);

/** The newest turn, and whether another process seems to work on it. */
export async function newestTurn(
  codex: CodexConnection,
  threadId: string,
): Promise<{ thread: Thread; turn?: Turn; isRunning: boolean }> {
  const [{ thread }, { data }] = await Promise.all([
    codex.request<{ thread: Thread }>("thread/read", { threadId }),
    codex.request<Page<Turn>>("thread/turns/list", {
      threadId,
      itemsView: "summary",
      limit: 1,
    }),
  ]);
  const turn = data.at(0);
  const isAtWork = turn !== undefined && isRunning(turn, thread);
  return { thread, turn, isRunning: isAtWork };
}

function toTurn(turn: Turn, running: boolean): SessionTurn {
  return {
    id: turn.id,
    status: running || turn.status === "inProgress" ? "running" : turn.status,
    startedAt: turn.startedAt === null ? undefined : isoTime(turn.startedAt),
    prompt: promptOf(turn.items),
    promptId: promptIdOf(turn.items),
    answer: answerOf(turn.items, turn.status === "completed"),
  };
}

/**
 * The summary of a turn has its first message and its answer. It leaves out what
 * the user wrote while Codex was working, a plan, and text that is unfinished.
 */
async function withDetails(
  codex: CodexConnection,
  threadId: string,
  turn: Turn,
): Promise<ThreadItem[]> {
  const items = await itemsOf(codex, threadId, turn);
  // These are only the last ones, so the first message can be missing.
  const found = new Set(items.map(({ id }) => id));
  return [...turn.items.filter(({ id }) => !found.has(id)), ...items];
}

// ── One turn ──

/** Searches the session newest first by default, optionally after a first page. */
export async function findTurn(
  codex: CodexConnection,
  threadId: string,
  isWanted: (turn: Turn) => boolean,
  cursor: string | null = null,
  sortDirection?: "asc" | "desc",
): Promise<Turn | undefined> {
  do {
    const page: Page<Turn> = await codex.request("thread/turns/list", {
      threadId,
      itemsView: "summary",
      cursor,
      sortDirection,
      limit: PAGE_SIZE,
    });
    const turn = page.data.find(isWanted);
    if (turn) return turn;
    cursor = page.nextCursor;
  } while (cursor);
  return undefined;
}

/** The last things that happened in a turn, oldest first. */
export async function itemsOf(
  codex: CodexConnection,
  threadId: string,
  turn: Turn,
): Promise<ThreadItem[]> {
  try {
    const { data } = await codex.request<Page<{ item: ThreadItem }>>(
      "thread/items/list",
      {
        threadId,
        turnId: turn.id,
        sortDirection: "desc",
        limit: PAGE_SIZE,
      },
    );
    return data.map(({ item }) => item).reverse();
  } catch {
    // Codex cannot do this for sessions that an older version started.
    return turn.items;
  }
}
