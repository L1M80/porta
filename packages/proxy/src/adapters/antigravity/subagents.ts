/** Turns the calls of Antigravity's subagent tools into items. */

import type {
  SubagentAction,
  SubagentEntry,
  SubagentItem,
} from "../../contract/index.js";
import { SUBAGENT, subagentTitle } from "../step-words.js";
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
      role: textField(agent, "Role", "role") ?? SUBAGENT,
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
        SUBAGENT,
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
      return { title: subagentTitle.invoke(agents.length), agents };
    }
    case "define": {
      const role = textField(args, "name", "Name") ?? "Subagent definition";
      const details = [
        ...detail("Description", textField(args, "description", "Description")),
        ...detail(
          "System prompt",
          textField(args, "system_prompt", "systemPrompt"),
        ),
      ];
      return {
        title: `Define ${role}`,
        agents: [{ role, typeName: "definition", details }],
      };
    }
    case "message": {
      const { id, role } = recipientOf(step, args);
      const details = detail("Message", textField(args, "Message", "message"));
      return {
        title: subagentTitle.message(role),
        agents: [{ id, role, typeName: "message", details }],
      };
    }
    case "manage": {
      const what = textField(args, "Action", "action") ?? "Manage";
      const ids = listField(
        args,
        "ConversationIds",
        "conversationIds",
        "conversation_ids",
      ).filter((id) => typeof id === "string" && id.trim());
      const details = detail("Conversation IDs", ids.join("\n"));
      const role = what.replaceAll("_", " ");
      return {
        title: managementTitle(what),
        agents: [{ role, typeName: "manage", details }],
      };
    }
  }
}

/** Until the message is sent, only the ID of the other conversation is known. */
function recipientOf(
  step: NativeStep,
  args: JsonRecord,
): Pick<SubagentEntry, "id" | "role"> {
  const isId = (text: string): boolean => CONVERSATION_ID.test(text);
  const to = textField(args, "Recipient", "recipient");
  const name = step.generic?.result?.payload?.recipientName || to;
  return {
    id: to && isId(to) ? to : undefined,
    role: name && !isId(name) ? name : SUBAGENT,
  };
}

function managementTitle(action: string): string {
  switch (action.toLowerCase()) {
    case "list":
      return subagentTitle.list;
    case "kill":
      return subagentTitle.stop;
    case "kill_all":
      return "Stop All Subagents";
    default:
      return subagentTitle.manage;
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
  const { title, agents } = describe(action, step, args);
  return {
    kind: "subagent",
    action,
    // The agent's own words say more.
    title:
      step.metadata?.toolSummary ||
      textField(args, "toolSummary", "tool_summary") ||
      title,
    description:
      step.metadata?.toolAction || textField(args, "toolAction", "tool_action"),
    agents,
  };
}
