/** Counts are safe to share. Details stay in the run's activity stream. */
import type { ActivityCounts, RunActivity } from "./contract/index.js";

export function activityCounts(
  steps: Iterable<RunActivity>,
): ActivityCounts | undefined {
  const result: ActivityCounts = {};
  for (const { item } of steps) {
    if (item.kind === "command") result.commands = (result.commands ?? 0) + 1;
    if (item.kind === "file_change") result.changes = (result.changes ?? 0) + 1;
    if (item.kind === "subagent" && item.action === "invoke")
      result.delegations = (result.delegations ?? 0) + 1;
  }
  return Object.keys(result).length ? result : undefined;
}
