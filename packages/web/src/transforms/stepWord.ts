/** The word at the end of a step's line, where there is something to say. */

import type {
  ApprovalItem,
  CommandItem,
  FileChangeItem,
  ItemStatus,
  SubagentItem,
  ToolItem,
} from "../contract";

export interface StepWord {
  text: string;
  /** Without one, the word is only for those who look for it. */
  tone?: "failed" | "live";
}

/** Without this, an edit that was refused looks like one that was made. */
const UNDONE: Partial<Record<ItemStatus, string>> = {
  canceled: "Canceled",
  interrupted: "Interrupted",
  invalid: "Invalid",
};

/** Subagents and commands can go on while other steps follow. */
const PROGRESS: Partial<Record<ItemStatus, string>> = {
  queued: "Queued",
  pending: "Queued",
  generating: "Running",
  running: "Running",
  waiting: "Waiting",
};

type Step =
  ApprovalItem | CommandItem | FileChangeItem | SubagentItem | ToolItem;

export function wordOf(step: Step): StepWord | undefined {
  const failed = (text: string): StepWord => ({ text, tone: "failed" });
  const { status = "done" } = step;
  const undone = UNDONE[status];
  if (undone) return failed(undone);
  // The code says more than that it failed.
  if (step.kind === "command" && step.exitCode) {
    return failed(`Exit code ${step.exitCode}`);
  }
  if (status === "failed") return failed("Failed");
  if (step.kind !== "subagent" && step.kind !== "command") return undefined;
  const isDone = step.kind === "subagent" && step.status === "done";
  const progress = isDone ? "Done" : PROGRESS[status];
  return progress ? { text: progress } : undefined;
}
