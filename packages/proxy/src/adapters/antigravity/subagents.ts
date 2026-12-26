/** Turns the calls of Antigravity's subagent tools into items. */

import type {
  SubagentAction,
  SubagentEntry,
  SubagentItem,
} from "../../contract/index.js";
import {
  isRecord,
  isSubagentMarker,
  type NativeStep,
  type NativeToolCall,
} from "./steps.js";

export const INVOKE_TOOL = "invoke_subagent";

const ACTIONS = new Map<string, SubagentAction>([
  [INVOKE_TOOL, "invoke"],
  ["define_subagent", "define"],
  ["manage_subagents", "manage"],
  ["send_message", "message"],
]);

type JsonRecord = Record<string, unknown>;

function parseArguments(argumentsJson = "{}"): JsonRecord {
  try {
    const parsed: unknown = JSON.parse(argumentsJson);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {}; // The item then shows without details.
  }
}

/** The first of these fields that has text. Spelling differs by version. */
function textField(value: JsonRecord, ...names: string[]): string | undefined {
  for (const name of names) {
    const field = value[name];
    if (typeof field === "string" && field.trim()) return field.trim();
  }
  return undefined;
}

function listField(value: JsonRecord, ...names: string[]): unknown[] {
  return names.map((name) => value[name]).find(Array.isArray) ?? [];
}

function detail(label: string, text?: string): SubagentEntry["details"] {
  return text ? [{ label, text }] : [];
}

function invokedAgents(step: NativeStep, args: JsonRecord): SubagentEntry[] {
  const native: JsonRecord[] = step.invokeSubagent?.subagents ?? [];
  const agents =
    native.length > 0
      ? native
      : listField(args, "Subagents", "subagents").filter(isRecord);
  if (agents.length > 0) {
    return agents.map((agent) => ({
      role: textField(agent, "Role", "role") ?? "Subagent",
      typeName:
        textField(agent, "TypeName", "typeName", "Name", "name") ?? "subagent",
      model: textField(agent, "Model", "model", "ModelTier", "modelTier"),
      details: detail(
        "Instructions",
        textField(agent, "Prompt", "prompt", "InitialPrompt", "initialPrompt"),
      ),
    }));
  }

  const single = step.invokeSubagent ?? {};
  return [
    {
      role:
        textField(single, "subagentName") ??
        textField(args, "SubagentName", "subagentName", "Role", "role") ??
        "Subagent",
      typeName: "subagent",
      details: detail(
        "Instructions",
        textField(single, "prompt") ?? textField(args, "Prompt", "prompt"),
      ),
    },
  ];
}

function agentsFor(
  action: SubagentAction,
  step: NativeStep,
  args: JsonRecord,
): SubagentEntry[] {
  switch (action) {
    case "invoke":
      return invokedAgents(step, args);
    case "define":
      return [
        {
          role: textField(args, "name", "Name") ?? "Subagent definition",
          typeName: "definition",
          details: [
            ...detail(
              "Description",
              textField(args, "description", "Description"),
            ),
            ...detail(
              "System prompt",
              textField(args, "system_prompt", "systemPrompt"),
            ),
          ],
        },
      ];
    case "message":
      return [
        {
          role: textField(args, "Recipient", "recipient") ?? "Subagent",
          typeName: "message",
          details: detail("Message", textField(args, "Message", "message")),
        },
      ];
    case "manage":
      return [
        {
          role: (textField(args, "Action", "action") ?? "Manage").replaceAll(
            "_",
            " ",
          ),
          typeName: "manage",
          details: detail(
            "Conversation IDs",
            listField(
              args,
              "ConversationIds",
              "conversationIds",
              "conversation_ids",
            )
              .filter((id) => typeof id === "string" && id.trim())
              .join("\n"),
          ),
        },
      ];
  }
}

function defaultTitle(
  action: SubagentAction,
  agents: SubagentEntry[],
  args: JsonRecord,
): string {
  switch (action) {
    case "invoke":
      return agents.length === 1
        ? "Subagent Invoked"
        : `${agents.length} Subagents Invoked`;
    case "define":
      return `Define ${agents[0].role}`;
    case "message":
      return `Message to ${agents[0].role}`;
    case "manage":
      switch (textField(args, "Action", "action")?.toLowerCase()) {
        case "list":
          return "List Subagents";
        case "kill_all":
          return "Stop All Subagents";
        case "kill":
          return "Stop Subagents";
        default:
          return "Manage Subagents";
      }
  }
}

/**
 * `plannedCall` is the call an earlier planner response announced. It explains
 * a marker that carries no call of its own.
 */
export function subagentItem(
  step: NativeStep,
  plannedCall?: NativeToolCall,
): SubagentItem | undefined {
  const call = step.metadata?.toolCall ?? plannedCall;
  const tool = call?.name || (isSubagentMarker(step) ? INVOKE_TOOL : "");
  const action = ACTIONS.get(tool);
  if (!action) return undefined;

  const args = parseArguments(call?.argumentsJson);
  const agents = agentsFor(action, step, args);
  return {
    kind: "subagent",
    action,
    title:
      step.metadata?.toolSummary ||
      textField(args, "toolSummary", "tool_summary") ||
      defaultTitle(action, agents, args),
    description:
      step.metadata?.toolAction || textField(args, "toolAction", "tool_action"),
    agents,
  };
}
