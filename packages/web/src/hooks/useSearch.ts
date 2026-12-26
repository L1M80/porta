import { useEffect, useState } from "react";
import { api, ContractMismatchError } from "../api/client";
import { agentsApi, threadsApi } from "../api/threads";
import type { NativeSession, ProjectRef, SessionRef } from "../contract";
import { isSameAgent, LOCAL_ANTIGRAVITY, sessionKey } from "../utils/agents";
import { describeError } from "../utils/describeError";
import { notSearched } from "../utils/notSearched";

const TYPING_PAUSE_MS = 400;

export interface SearchResult {
  key: string;
  title: string;
  snippets: string[];
  /** Number of matches, or whose session it is and in which project. */
  detail: string;
  target:
    | { kind: "conversation"; id: string }
    | { kind: "thread"; id: string }
    | { kind: "session"; session: SessionRef };
}

/** What one place knows about a text. */
interface Found {
  results: SearchResult[];
  /** What it could not search, in sentences. */
  missing?: string[];
}

const snippetsOf = (snippet?: string) => (snippet ? [snippet] : []);

const inProject = (what: string, project?: ProjectRef) =>
  project ? `${what} · ${project.name}` : what;

/** A session that continues in a thread, or has its own page, opens there. */
function targetOf(session: NativeSession): SearchResult["target"] {
  if (session.threadId) return { kind: "thread", id: session.threadId };
  return isSameAgent(session, LOCAL_ANTIGRAVITY)
    ? { kind: "conversation", id: session.nativeSessionId }
    : { kind: "session", session };
}

/** Every place to look in. Results appear in this order, each one once. */
const sources = (nameOf: (session: NativeSession) => string) => [
  async (text: string): Promise<Found> => {
    const { threads } = await threadsApi.search(text);
    return {
      results: threads.map(({ id, title, project, snippet }) => ({
        key: id,
        title,
        snippets: snippetsOf(snippet),
        detail: inProject("Thread", project),
        target: { kind: "thread", id },
      })),
    };
  },
  async (text: string): Promise<Found> => {
    const { results } = await api.search(text);
    return {
      results: results.map(({ id, title, snippets, matchCount }) => ({
        key: id,
        title,
        snippets,
        detail: `${matchCount} match${matchCount === 1 ? "" : "es"}`,
        target: { kind: "conversation", id },
      })),
    };
  },
  async (text: string): Promise<Found> => {
    const response = await agentsApi.sessions({ q: text });
    return {
      results: response.sessions.map((session) => {
        const target = targetOf(session);
        return {
          key: target.kind === "session" ? sessionKey(session) : target.id,
          title: session.title,
          snippets: snippetsOf(session.snippet),
          detail: inProject(nameOf(session), session.project),
          target,
        };
      }),
      missing: notSearched(response, "Older sessions can be missing here."),
    };
  },
];

function nothingFound(err: unknown): Found {
  // A server without Antigravity or shared threads lacks some of the places.
  const isAbsent = err instanceof ContractMismatchError;
  return { results: [], missing: isAbsent ? [] : [describeError(err)] };
}

interface UseSearchResult {
  results: SearchResult[];
  /** What could not be searched, in sentences. */
  missing: string[];
  searching: boolean;
}

/** Searches everywhere at once. Slow places add their results later. */
export function useSearch(
  text: string,
  nameOf: (session: NativeSession) => string,
): UseSearchResult {
  const [state, setState] = useState<{
    text: string;
    found: (Found | undefined)[];
  }>({ text: "", found: [] });

  useEffect(() => {
    if (!text) return;
    let isCurrent = true;
    const timer = setTimeout(() => {
      const places = sources(nameOf);
      setState({ text, found: places.map(() => undefined) });
      places.forEach(async (search, place) => {
        const answer = await search(text).catch(nothingFound);
        if (!isCurrent) return;
        setState(({ found }) => ({
          text,
          found: found.map((known, i) => (i === place ? answer : known)),
        }));
      });
    }, TYPING_PAUSE_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [text, nameOf]);

  const found = state.text === text ? state.found : [];
  const byKey = new Map<string, SearchResult>();
  for (const result of found.flatMap((place) => place?.results ?? [])) {
    if (!byKey.has(result.key)) byKey.set(result.key, result);
  }
  return {
    results: [...byKey.values()],
    // Several places can fail for the same reason.
    missing: [...new Set(found.flatMap((place) => place?.missing ?? []))],
    searching: !!text && (state.text !== text || found.includes(undefined)),
  };
}
