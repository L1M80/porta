import { useEffect, useState } from "react";
import { api } from "../api/client";
import { threadsApi } from "../api/threads";

const TYPING_PAUSE_MS = 400;

export interface SearchResult {
  key: string;
  title: string;
  snippets: string[];
  /** Number of matches, or the project of the thread. */
  detail: string;
  target: { kind: "conversation" | "thread"; id: string };
}

/** Every place to look in. Results appear in this order. */
const SOURCES = [
  async (text: string): Promise<SearchResult[]> => {
    const { threads } = await threadsApi.search(text);
    return threads.map(({ id, title, project, snippet }) => ({
      key: id,
      title,
      snippets: snippet ? [snippet] : [],
      detail: project ? `Thread · ${project.name}` : "Thread",
      target: { kind: "thread", id },
    }));
  },
  async (text: string): Promise<SearchResult[]> => {
    const { results } = await api.search(text);
    return results.map(({ id, title, snippets, matchCount }) => ({
      key: id,
      title,
      snippets,
      detail: `${matchCount} match${matchCount === 1 ? "" : "es"}`,
      target: { kind: "conversation", id },
    }));
  },
];

interface UseSearchResult {
  results: SearchResult[];
  searching: boolean;
}

/** Searches everywhere at once. Slow places add their results later. */
export function useSearch(text: string): UseSearchResult {
  const [state, setState] = useState<{
    text: string;
    found: (SearchResult[] | undefined)[];
  }>({ text: "", found: [] });

  useEffect(() => {
    if (!text) return;
    let isCurrent = true;
    const timer = setTimeout(() => {
      setState({ text, found: SOURCES.map(() => undefined) });
      SOURCES.forEach(async (search, place) => {
        // An older server has no shared threads.
        const answer = await search(text).catch(() => []);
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
  }, [text]);

  const found = state.text === text ? state.found : [];
  return {
    results: found.flatMap((results) => results ?? []),
    searching: !!text && (state.text !== text || found.includes(undefined)),
  };
}
