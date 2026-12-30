/** Shared extraction on both sides. A prompt, thought, or command is not a result. */
import type {
  ActivityItem,
  Artifact,
  PinArtifactRequest,
  SubagentEntry,
} from "./contract/index.js";

export const quoteResult = (text: string) =>
  text
    .split(/\r\n?|\n/)
    .map((line) => "> " + line)
    .join("\n");

export function sameSource(
  a: PinArtifactRequest,
  b: PinArtifactRequest,
): boolean {
  return (
    a.runId === b.runId &&
    a.itemId === b.itemId &&
    (a.childId || b.childId
      ? a.childId === b.childId
      : a.agentIndex === b.agentIndex)
  );
}

export function childAnswer(entry: SubagentEntry): string | undefined {
  if (entry.status && entry.status !== "done") return;
  // Older activity files only have labelled fields.
  const legacy =
    !entry.id &&
    !entry.status &&
    !entry.details.some((detail) => detail.isResult !== undefined);
  return (
    entry.details
      .filter(
        ({ label, isResult }) =>
          isResult || (legacy && (label === "Answer" || label === "Report")),
      )
      .map((d) => d.text)
      .join("\n\n")
      .trim() || undefined
  );
}

export function activityResult(
  item: ActivityItem,
  agentIndex?: number,
): { kind: Artifact["kind"]; text: string; childId?: string } | undefined {
  if (item.kind === "file_change" && agentIndex === undefined) {
    if (item.status && item.status !== "done") return;
    const text = [...new Set([item.path, item.description].filter(Boolean))]
      .join("\n")
      .trim();
    if (text) return { kind: "file", text };
  }
  if (
    item.kind === "subagent" &&
    item.action !== "define" &&
    agentIndex !== undefined
  ) {
    const agent = item.agents[agentIndex];
    if (agent?.status !== "done" && item.status && item.status !== "done")
      return;
    const text = agent && childAnswer(agent);
    if (text) return { kind: "child", text, childId: agent.id };
  }
}
