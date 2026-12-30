/** Shared extraction on both sides. A prompt, thought, or command is not a result. */
import type {
  ActivityItem,
  Artifact,
  PinArtifactRequest,
  SubagentEntry,
} from "./contract/index.js";

export function sameSource(
  a: PinArtifactRequest,
  b: PinArtifactRequest,
): boolean {
  return (
    a.runId === b.runId &&
    a.itemId === b.itemId &&
    a.agentIndex === b.agentIndex
  );
}

export function childAnswer(entry: SubagentEntry): string | undefined {
  // Older activity files only have labelled fields.
  return (
    entry.details
      .filter(({ label }) => label === "Answer" || label === "Report")
      .map((d) => d.text)
      .join("\n\n")
      .trim() || undefined
  );
}

export function activityResult(
  item: ActivityItem,
  agentIndex?: number,
): { kind: Artifact["kind"]; text: string } | undefined {
  if (item.status && item.status !== "done") return;
  if (item.kind === "file_change" && agentIndex === undefined) {
    const text = [...new Set([item.path, item.description].filter(Boolean))]
      .join("\n")
      .trim();
    if (text) return { kind: "file", text };
  }
  if (item.kind === "subagent" && agentIndex !== undefined) {
    const agent = item.agents[agentIndex];
    const text = agent && childAnswer(agent);
    if (text) return { kind: "child", text };
  }
}
