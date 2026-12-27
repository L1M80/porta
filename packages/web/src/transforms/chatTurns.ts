/** A turn of the agent is everything that it does between two messages of the human. */

import type { AgentMessageItem } from "../contract";
import type { ChatEntry, ChatStep } from "../types";

/** Where the last turn begins. That is the end if the human has the last word. */
export const lastTurn = (entries: ChatEntry[]): number =>
  entries.map(({ role }) => role).lastIndexOf("user") + 1;

export const beginsTurn = (entries: ChatEntry[], index: number): boolean =>
  entries[index].role !== "user" &&
  (index === 0 || entries[index - 1].role === "user");

type PlanStep = ChatStep & { item: AgentMessageItem };

const isPlan = (entry: ChatEntry): entry is PlanStep =>
  entry.role === "system" &&
  entry.item.kind === "agent_message" &&
  !!entry.item.plan;

/** What the agent has to say after its steps. */
const isResult = (entry: ChatEntry): boolean =>
  entry.role === "assistant" ||
  (entry.role === "system" && entry.item.kind === "error");

interface PinnedPlan {
  step: PlanStep;
  /** The entry right below it. Without one, the plan is the last thing. */
  above?: ChatEntry;
}

/**
 * The newest plan of the last turn. It stands right above what the agent says
 * next, so nobody has to look for it among the steps.
 */
export function pinnedPlan(entries: ChatEntry[]): PinnedPlan | undefined {
  const turn = entries.slice(lastTurn(entries));
  const step = turn.filter(isPlan).at(-1);
  if (!step) return undefined;
  return { step, above: turn.slice(turn.indexOf(step)).find(isResult) };
}
