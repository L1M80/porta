/** Turns the calls of Antigravity's subagent tools into items. */

import type {
  SubagentAction,
  SubagentEntry,
  SubagentItem,
} from "../../contract/index.js";
import { subagentTitle } from "../step-words.js";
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

const CONVERSATION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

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
      model: modelOf(agent),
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

/** A placeholder is only a number, which says nothing to a person. */
function modelOf(agent: JsonRecord): string | undefined {
  const model = textField(agent, "Model", "model", "ModelTier", "modelTier");
  return model?.startsWith("MODEL_PLACEHOLDER") ? undefined : model;
}

/** What the call is about. */
function describe(
  action: SubagentAction,
  step: NativeStep,
  args: JsonRecord,
): Pick<SubagentItem, "title" | "agents"> {
  switch (action) {
    case "invoke": {
      const agents = invokedAgents(step, args);
      return { title: subagentTitle.started(agents.length), agents };
    }
    case "define": {
      const name = textField(args, "name", "Name");
      const details = [
        ...detail("Description", textField(args, "description", "Description")),
        ...detail(
          "System prompt",
          textField(args, "system_prompt", "systemPrompt"),
        ),
      ];
      return {
        title: name ? `Defined the subagent ${name}` : "Defined a subagent",
        agents: [{ role: name ?? "Subagent", typeName: "definition", details }],
      };
    }
    case "message": {
      const name = recipientOf(step, args);
      const details = detail("Message", textField(args, "Message", "message"));
      return {
        title: subagentTitle.messaged(name),
        agents: [{ role: name ?? "Subagent", typeName: "message", details }],
      };
    }
    case "manage": {
      const ids = listField(
        args,
        "ConversationIds",
        "conversationIds",
        "conversation_ids",
      ).filter((id) => typeof id === "string" && id.trim());
      const details = detail("Conversation IDs", ids.join("\n"));
      return {
        title: managementTitle(textField(args, "Action", "action"), ids.length),
        agents: [{ role: "Subagents", typeName: "manage", details }],
      };
    }
  }
}

/** Until the message is sent, only the ID of the other conversation is known. */
function recipientOf(step: NativeStep, args: JsonRecord): string | undefined {
  const name =
    step.generic?.result?.payload?.recipientName ||
    textField(args, "Recipient", "recipient");
  return name && CONVERSATION_ID.test(name) ? undefined : name;
}

function managementTitle(action: string | undefined, amount: number): string {
  switch (action?.toLowerCase()) {
    case "list":
      return subagentTitle.listed;
    case "kill":
      return subagentTitle.stopped(amount);
    case "kill_all":
      return "Stopped all subagents";
    default:
      return subagentTitle.managed;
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
  const summary =
    step.metadata?.toolSummary ||
    textField(args, "toolSummary", "tool_summary") ||
    step.metadata?.toolAction ||
    textField(args, "toolAction", "tool_action");
  return {
    kind: "subagent",
    action,
    ...describe(action, step, args),
    description: summary,
  };
}
