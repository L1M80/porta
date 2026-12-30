/** The steps of a turn, read from the transcript of its session. */

import type { ActivityItem } from "../../contract/index.js";
import { linesBackwards } from "./backward-lines.js";
import {
  isAnswer,
  isNotification,
  notificationIn,
  promptOf,
} from "./entries.js";
import {
  asRecord,
  asText,
  contentBlocks,
  parseLine,
  type Json,
} from "./json.js";
import { afterTask, messageTo } from "./subagents.js";
import { isInBackground, startedItem, withResult } from "./tool-items.js";

/**
 * What the agent did after a prompt and wrote on the way to its answer, oldest
 * first. The ID of a step stays the same while the turn goes on.
 */
export async function readSteps(
  path: string,
  promptId: string,
): Promise<Map<string, ActivityItem>> {
  const steps = new Map<string, ActivityItem>();
  const inputs = new Map<string, Json>();
  let texts: string[] = [];
  // Counted as in `LiveTurn`, because these take the place of its steps.
  let comments = 0;
  // Any other call has its result long before the next turn.
  const goesOn = (id: string) => steps.get(id)?.status === "running";
  for (const entry of await replyTo(path, promptId)) {
    // It started another turn. The text before it is an answer of its own.
    if (isNotification(entry)) texts = [];
    const task = notificationIn(entry);
    const changed = task ? afterTask(steps, task, goesOn) : [];
    for (const [id, item] of changed) steps.set(id, item);
    for (const block of contentBlocks(asRecord(entry.message))) {
      if (block.type === "text" && isAnswer(entry)) {
        texts.push(asText(block.text));
      } else if (block.type === "tool_use") {
        const text = texts.splice(0).join("\n\n");
        if (text.trim()) {
          const item = { kind: "agent_message", text, status: "done" } as const;
          steps.set(`text-${++comments}`, item);
        }
        const id = asText(block.id);
        const item = startedItem(block);
        if (item) steps.set(id, item);
        inputs.set(id, asRecord(block.input));
      } else if (block.type === "tool_result") {
        const id = asText(block.tool_use_id);
        const item = steps.get(id);
        if (item)
          steps.set(id, afterResult(item, block, entry, inputs.get(id) ?? {}));
      }
    }
  }
  return steps;
}

/** The entries after a prompt, up to the next one on each side. */
async function replyTo(path: string, promptId: string): Promise<Json[]> {
  const newer: Json[] = [];
  for await (const lines of linesBackwards(path)) {
    for (const line of lines) {
      const entry = line.includes('"uuid"') && parseLine(line.toString("utf8"));
      if (!entry) continue;
      if (entry.uuid === promptId) return followersOf(entry, newer.reverse());
      newer.push(entry);
    }
  }
  return [];
}

function followersOf(prompt: Json, newer: Json[]): Json[] {
  const known = new Set([prompt.uuid]);
  return newer.filter((entry) => {
    const follows =
      known.has(entry.parentUuid ?? entry.logicalParentUuid) &&
      !promptOf(entry);
    if (follows) known.add(entry.uuid);
    return follows;
  });
}

function afterResult(
  item: ActivityItem,
  block: Json,
  { toolUseResult, toolDenialKind, toolCallEnded }: Json,
  input: Json,
): ActivityItem {
  const result = asRecord(toolUseResult);
  if (isInBackground(item, result)) return item;
  // The result of a call that was denied or stopped only repeats that.
  if (toolCallEnded === "stopped_during_run")
    return { ...item, status: "interrupted" };
  if (toolDenialKind) return { ...item, status: "canceled" };
  const isMessage = item.kind === "subagent" && item.action === "message";
  // Porta has let it through, as in `LiveTurn`.
  const called = isMessage ? messageTo(item, asText(input.to)) : item;
  return withResult(called, block, result);
}
