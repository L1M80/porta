import { useEffect, useState } from "react";
import { api, ContractMismatchError } from "../api/client";
import { agentsApi, threadsApi } from "../api/threads";
import type { NativeSession } from "../contract";
import {
  chatEntry,
  findEntry,
  NO_PROJECT,
  sessionEntry,
  threadEntry,
  type SidebarEntry,
} from "../transforms/sidebarEntries";
import { describeError } from "../utils/describeError";
import { notSearched } from "../utils/notSearched";

const TYPING_PAUSE_MS = 400;

interface Hit {
  entry: SidebarEntry;
  /** The places in the text. */
  snippets: string[];
  /** How many there are in all. Only Antigravity's chats have the number. */
  matchCount?: number;
}

export interface SearchResult extends Hit {
  /** Its name, or that there is none. Missing while nobody knows. */
  project?: string;
}

/** What one place knows about a text. */
interface Found {
  hits: Hit[];
  /** What it could not search, in sentences. */
  missing?: string[];
}

const snippetsOf = (snippet?: string) => (snippet ? [snippet] : []);

/** Every place to look in. Results appear in this order, each one once. */
const sources = (nameOf: (session: NativeSession) => string) => [
  async (text: string): Promise<Found> => {
    const { threads } = await threadsApi.search(text);
    return {
      hits: threads.map((thread) => ({
        entry: threadEntry(thread),
        snippets: snippetsOf(thread.snippet),
      })),
    };
  },
  async (text: string): Promise<Found> => {
    const { results } = await api.search(text);
    return {
      hits: results.map(({ id, title, snippets, matchCount }) => ({
        entry: chatEntry(id, title),
        snippets,
        matchCount,
      })),
    };
  },
  async (text: string): Promise<Found> => {
    const response = await agentsApi.sessions({ q: text });
    return {
      hits: response.sessions.map((session) => ({
        entry: sessionEntry(session, nameOf),
        snippets: snippetsOf(session.snippet),
      })),
      missing: notSearched(response, "Older sessions can be missing here."),
    };
  },
];

function nothingFound(err: unknown): Found {
  // A server without Antigravity or shared threads lacks some of the places.
  const isAbsent = err instanceof ContractMismatchError;
  return { hits: [], missing: isAbsent ? [] : [describeError(err)] };
}

/** Takes the entry of the list, if it has one. So the two never disagree. */
function toResult(hit: Hit, list: SidebarEntry[]): SearchResult {
  const { entry } = hit;
  const listed = findEntry(list, entry.key);
  const { kind, project } = listed ?? entry;
  // The search in the chats with Antigravity does not tell their projects.
  const isKnown = listed || kind !== "conversation";
  return {
    ...hit,
    entry: listed ?? entry,
    project: project ?? (isKnown ? NO_PROJECT : undefined),
  };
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
  list: SidebarEntry[],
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
  for (const hit of found.flatMap((place) => place?.hits ?? [])) {
    const result = toResult(hit, list);
    if (!byKey.has(result.entry.key)) byKey.set(result.entry.key, result);
  }
  return {
    results: [...byKey.values()],
    // Several places can fail for the same reason.
    missing: [...new Set(found.flatMap((place) => place?.missing ?? []))],
    searching: !!text && (state.text !== text || found.includes(undefined)),
  };
}
