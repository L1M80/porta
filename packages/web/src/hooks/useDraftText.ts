import { useState, useCallback } from "react";
import { NEW_CHAT } from "../api/outboxes";
import type { AgentInvite, AgentRef } from "../contract";

/** Persist draft text per cascadeId across re-renders, HMR, and page reloads. */
const DRAFT_PREFIX = "porta:draft:";
const draftStore = {
  get(key: string): string {
    try {
      return localStorage.getItem(DRAFT_PREFIX + key) ?? "";
    } catch {
      return "";
    }
  },
  set(key: string, value: string): void {
    try {
      if (value) {
        localStorage.setItem(DRAFT_PREFIX + key, value);
      } else {
        localStorage.removeItem(DRAFT_PREFIX + key);
      }
    } catch {
      // localStorage might be full or unavailable
    }
  },
  delete(key: string): void {
    try {
      localStorage.removeItem(DRAFT_PREFIX + key);
    } catch {
      // localStorage can be unavailable in restricted browser contexts.
    }
  },
};

/** Where the chat begins for which somebody is writing. */
export interface NewChatPlace {
  /** Missing while Porta knows none. */
  project?: string;
  /** Missing while the usual one will do. */
  agent?: AgentRef;
  /** Missing while the folder of the project will do. */
  folder?: { path: string; on: string };
  /** More agents that take part from the start. */
  others?: AgentInvite[];
}

const PLACE = "porta:draft-place";

/** Goes with the text for a new chat, and means nothing without one. */
export const placeStore = {
  get(): NewChatPlace | undefined {
    if (!draftStore.get(NEW_CHAT).trim()) return undefined;
    try {
      return JSON.parse(localStorage.getItem(PLACE) ?? "{}");
    } catch {
      return {};
    }
  },
  set(place: NewChatPlace): void {
    try {
      localStorage.setItem(PLACE, JSON.stringify(place));
    } catch {
      // Then the text is not kept either.
    }
  },
};

interface UseDraftTextResult {
  draftText: string;
  handleDraftChange: (text: string) => void;
}

/**
 * Manages per-conversation draft text with localStorage persistence.
 * Saves the current draft when switching away, loads the new draft when switching to.
 * Without an ID, it is the text for a new chat.
 */
export function useDraftText(activeId: string | null): UseDraftTextResult {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftKey = activeId ?? NEW_CHAT;
  const draftText = drafts[draftKey] ?? draftStore.get(draftKey);

  const handleDraftChange = useCallback(
    (text: string) => {
      setDrafts((prev) => ({ ...prev, [draftKey]: text }));
      draftStore.set(draftKey, text);
    },
    [draftKey],
  );

  return { draftText, handleDraftChange };
}

export { draftStore };
