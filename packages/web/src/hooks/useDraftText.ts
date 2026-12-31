import { useState, useCallback } from "react";
import { NEW_CHAT } from "../api/outboxes";
import type { NewChatChoice } from "../components/NewChatPage";
import type { AgentRef } from "../contract";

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

/** Same key as when a draft could only be addressed to one agent. */
const PLACE = "porta:draft-place";

const isAgent = (value: AgentRef) =>
  typeof value?.adapterId === "string" &&
  typeof value.environmentId === "string";

/** Keep the recipients, not permission to make changes, across reloads. */
function recipients(choice: NewChatChoice): NewChatChoice {
  const { agent, folder, model, effort, access, others } = choice;
  const safe = (level: NewChatChoice["access"]) =>
    level === "plan" || level === "ask" || level === undefined ? level : "ask";
  return {
    agent,
    folder,
    ...(choice.parallel === true ? { parallel: true } : {}),
    ...(choice.volunteers === true ? { volunteers: true } : {}),
    ...(choice.driverIndex !== undefined
      ? { driverIndex: choice.driverIndex }
      : {}),
    model,
    effort,
    access: safe(access),
    others: others?.map((other) => ({ ...other, access: safe(other.access) })),
  };
}

export const placeStore = {
  get(): NewChatChoice {
    if (!draftStore.get(NEW_CHAT).trim()) return {};
    try {
      const place: NewChatChoice & { project?: string } = JSON.parse(
        localStorage.getItem(PLACE) ?? "{}",
      );
      const { agent, folder, others } = place;
      if (agent && !isAgent(agent)) return {};
      if (
        others !== undefined &&
        !(Array.isArray(others) && others.every(isAgent))
      )
        return {};
      if (place.model !== undefined && typeof place.model !== "string")
        return {};
      if (place.effort !== undefined && typeof place.effort !== "string")
        return {};
      if (folder) {
        if (typeof folder.path !== "string" || typeof folder.on !== "string")
          return {};
        folder.project ??= place.project;
      }
      return recipients(place);
    } catch {
      return {};
    }
  },
  set(place: NewChatChoice, hasText: boolean) {
    try {
      if (hasText)
        localStorage.setItem(PLACE, JSON.stringify(recipients(place)));
      else localStorage.removeItem(PLACE);
    } catch {
      // Drafts still work in memory when storage is unavailable.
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
