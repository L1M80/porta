/** Finds the plan that an agent follows, and where it stands in the chat. */

import type { ChatEntry, ChatMessage } from "../types";

/** The newest plan since the human has last said something. */
export function newestPlan(entries: ChatEntry[]): ChatMessage | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry.role === "user") return undefined;
    if (entry.role === "assistant" && entry.thoughts) return entry;
  }
  return undefined;
}

/** What the agent has said since it made a plan, if it has said anything. */
export const saidAfter = (
  entries: ChatEntry[],
  plan: ChatMessage,
): ChatEntry | undefined =>
  entries
    .slice(entries.indexOf(plan))
    .find((entry) => entry.role === "assistant" && entry.content.trim());
