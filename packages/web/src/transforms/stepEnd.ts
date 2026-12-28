/** How far a step is, and how it has ended: the color of its card, and a word. */

import type { CommandItem, ItemStatus } from "../contract";

export interface StepEnd {
  /** A class of the card. */
  color?: "cmd-ok" | "cmd-fail" | "cmd-wait";
  word?: string;
}

const FAILED: Partial<Record<ItemStatus, string>> = {
  invalid: "Invalid",
  canceled: "Canceled",
  failed: "Failed",
  interrupted: "Interrupted",
};

const UNDER_WAY: Partial<Record<ItemStatus, string>> = {
  generating: "Generating",
  queued: "Queued",
  pending: "Pending",
  running: "Running",
  waiting: "Waiting",
};

/** Without this, an edit that was refused looks like one that was made. */
export function endOf(status: ItemStatus = "done"): StepEnd {
  const word = FAILED[status];
  return word ? { color: "cmd-fail", word } : {};
}

export function endOfCommand({
  status,
  exitCode,
}: Pick<CommandItem, "status" | "exitCode">): StepEnd {
  if (status === "waiting") return { color: "cmd-wait" };
  if (exitCode === undefined) return endOf(status);
  return { color: exitCode === 0 ? "cmd-ok" : "cmd-fail" };
}

export function endOfSubagent(status?: ItemStatus): StepEnd {
  if (status === "done") return { color: "cmd-ok", word: "Done" };
  const word = status && UNDER_WAY[status];
  return word ? { color: "cmd-wait", word } : endOf(status);
}
