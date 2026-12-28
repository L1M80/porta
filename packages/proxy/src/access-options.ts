/** Shared by the hub and the browser, including while only one has updated. */
import type { AccessLevel, AccessOption } from "./contract/index.js";

/** Older machines only advertised whether these two choices were available. */
export function accessOptions(
  levels: AccessOption[] | boolean,
): AccessOption[] {
  if (Array.isArray(levels)) return levels;
  if (levels !== true) return [];
  return [
    {
      level: "ask",
      name: "Ask first",
      description: "Before it changes anything",
    },
    {
      level: "edit",
      name: "Edit files",
      description: "In the project, without asking",
    },
  ];
}

/** An agent cannot opt the human in to automatic approvals or Full access. */
export function usualAccess(levels: AccessOption[]): AccessLevel {
  return (
    levels.find(({ level }) => level !== "full" && level !== "auto")?.level ??
    "ask"
  );
}

/**
 * Only a deliberate choice of automatic review carries over to agent replies.
 * A reconnected machine may no longer offer it.
 */
export function discussionAccess(
  chosen: AccessLevel,
  levels: AccessOption[] | undefined,
): "auto" | "ask" {
  return chosen === "auto" && levels?.some(({ level }) => level === "auto")
    ? "auto"
    : "ask";
}
