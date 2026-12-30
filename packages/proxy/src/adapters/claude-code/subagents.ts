/** Shows what Claude Code does with subagents, and what becomes of them. */

import type {
  ActivityItem,
  ItemStatus,
  SubagentEntry,
  SubagentItem,
} from "../../contract/index.js";
import { SUBAGENT, subagentTitle } from "../step-words.js";
import { isUnderWay } from "../subagents.js";
import { limitText } from "../text.js";
import { linesBackwards } from "./backward-lines.js";
import {
  asRecord,
  asText,
  contentBlocks,
  parseLine,
  type Json,
} from "./json.js";

/** The second one is what older versions call it. */
const INVOKE_TOOLS = new Set(["Agent", "Task"]);
/** It can also reach other sessions of the user, so Porta looks at each use. */
export const MESSAGE_TOOL = "SendMessage";

// ── Calls ──

/** What a call shows until it has a result. Undefined for any other tool. */
export function subagentCall(
  tool: string,
  input: Json,
): SubagentItem | undefined {
  if (INVOKE_TOOLS.has(tool)) return invocation(input);
  return tool === MESSAGE_TOOL ? message(input) : undefined;
}

function invocation(input: Json): SubagentItem {
  const description = asText(input.description);
  return {
    kind: "subagent",
    action: "invoke",
    title: subagentTitle.invoke(),
    description: description || undefined,
    agents: [
      {
        role: description || SUBAGENT,
        typeName: asText(input.subagent_type) || "general-purpose",
        model: asText(input.model) || undefined,
        details: [
          { label: "Instructions", text: limitText(asText(input.prompt)) },
        ],
      },
    ],
  };
}

function message(input: Json): SubagentItem {
  const text = asText(input.message);
  return {
    kind: "subagent",
    action: "message",
    title: subagentTitle.message(),
    description: asText(input.summary) || undefined,
    agents: [
      {
        role: SUBAGENT,
        typeName: "subagent",
        details: text ? [{ label: "Message", text: limitText(text) }] : [],
      },
    ],
  };
}

const withAgent = (
  item: SubagentItem,
  changes: Partial<SubagentEntry>,
): SubagentItem => ({
  ...item,
  agents: item.agents.map((agent) => ({ ...agent, ...changes })),
});

/** A message that Porta let through, so it is for this subagent. */
export const messageTo = (item: SubagentItem, id: string): SubagentItem =>
  withAgent(item, { id });

/** The item after its call. The answer to a message only comes later. */
export function afterSubagentCall(
  item: SubagentItem,
  failed: boolean,
  report: string,
  result: Json,
): SubagentItem {
  const called: SubagentItem = { ...item, status: failed ? "failed" : "done" };
  if (item.action === "message") return called;
  const status = failed ? "failed" : statusIn(result);
  // Otherwise the text only tells the model that the work has begun.
  const details =
    report && status !== "running"
      ? [
          {
            label: "Report",
            text: limitText(report),
            ...(status === "done" ? { isResult: true } : {}),
          },
        ]
      : [];
  const id = asText(result.agentId);
  return withAgent(called, {
    ...(id ? { id } : {}),
    status,
    details: [...item.agents[0].details, ...details],
  });
}

/** How far a subagent is when its call has a result. */
function statusIn({ status }: Json): ItemStatus | undefined {
  switch (status) {
    case undefined:
    case "completed":
      return "done";
    case "async_launched":
      return "running";
    default:
      return undefined; // It can go on in another process, for example.
  }
}

// ── What becomes of them ──

const TASK_ENDS: Record<string, ItemStatus> = {
  completed: "done",
  failed: "failed",
  killed: "canceled",
  stopped: "canceled",
};

/**
 * The steps that change when Claude Code tells about a task, by their ID. That
 * is anything that takes a while. Most tasks end with their call, and then only
 * a subagent needs the news. `goesOn` tells which other calls do.
 */
export function afterTask(
  items: ReadonlyMap<string, ActivityItem>,
  task: Json,
  goesOn: (callId: string) => boolean,
): [string, ActivityItem][] {
  const hasBegun = task.subtype === "task_started";
  const status = hasBegun ? "running" : TASK_ENDS[asText(task.status)];
  const callId = asText(task.tool_use_id);
  const calls = callsAbout(items, asText(task.task_id), callId);
  if (calls.length > 0) {
    const newest = calls.at(-1);
    return calls
      .filter(
        (call) => call === newest || isUnderWay(call[1].agents[0].status),
      )
      .map(([id, item]) => [id, withAgent(item, { status })]);
  }
  const item = items.get(callId);
  return item && !hasBegun && goesOn(callId)
    ? [[callId, { ...item, status }]]
    : [];
}

/** The calls about a subagent. The first one does not know its ID at once. */
function callsAbout(
  items: ReadonlyMap<string, ActivityItem>,
  id: string,
  callId: string,
): [string, SubagentItem][] {
  const calls = [...items].filter(
    (entry): entry is [string, SubagentItem] => entry[1].kind === "subagent",
  );
  const known = calls.filter(([, { agents }]) => agents[0].id === id);
  return known.length > 0 ? known : calls.filter(([key]) => key === callId);
}

// ── Messages ──

/** Whether one of these calls started the subagent with this ID. */
export const hasStarted = (
  items: ReadonlyMap<string, ActivityItem>,
  id: string,
): boolean =>
  [...items.values()].some(
    (item) =>
      item.kind === "subagent" &&
      item.action === "invoke" &&
      item.agents[0].id === id,
  );

/**
 * Whether a session did, as its transcript tells. The result of any other tool
 * can hold such an ID as well, and that can come from anywhere.
 */
export async function hasStartedBefore(
  path: string,
  id: string,
): Promise<boolean> {
  /** Calls with the ID in their result. They are further up in the file. */
  const calls = new Set<string>();
  const wanted = [JSON.stringify(id)];
  for await (const lines of linesBackwards(path)) {
    for (const line of lines) {
      if (!wanted.some((text) => line.includes(text))) continue;
      const entry = parseLine(line.toString("utf8")) ?? {};
      const isAbout = asRecord(entry.toolUseResult).agentId === id;
      for (const block of contentBlocks(asRecord(entry.message))) {
        if (isAbout && block.type === "tool_result") {
          const callId = asText(block.tool_use_id);
          calls.add(callId);
          wanted.push(JSON.stringify(callId));
        } else if (
          block.type === "tool_use" &&
          calls.has(asText(block.id)) &&
          INVOKE_TOOLS.has(asText(block.name))
        ) {
          return true;
        }
      }
    }
  }
  return false;
}
