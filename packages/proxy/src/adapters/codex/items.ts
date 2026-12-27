/** Turns what Codex did into Porta's activity items. */

import type {
  ActivityItem,
  DiffLine,
  FileChangeItem,
  ItemStatus,
  SubagentAction,
  SubagentItem,
  ToolItem,
} from "../../contract/index.js";
import {
  code,
  fileWord,
  line,
  subagentTitle,
  toolLine,
} from "../step-words.js";
import { limitDiff, limitText } from "../text.js";
import type { FileChange, ThreadItem } from "./protocol.js";
import { withoutShell } from "./text.js";

export interface Activity {
  id: string;
  item: ActivityItem;
}

type ItemOf<T extends ThreadItem["type"]> = Extract<ThreadItem, { type: T }>;

const STATUSES: Record<string, ItemStatus> = {
  inProgress: "running",
  completed: "done",
  failed: "failed",
  // The human said no, so it never ran.
  declined: "canceled",
  interrupted: "interrupted",
};

const SUBAGENT_TOOLS: Record<
  string,
  { action: SubagentAction; title: string }
> = {
  spawnAgent: { action: "invoke", title: subagentTitle.started() },
  sendInput: { action: "message", title: subagentTitle.messaged() },
  sendMessage: { action: "message", title: subagentTitle.messaged() },
  followupTask: { action: "message", title: subagentTitle.messaged() },
  resumeAgent: { action: "manage", title: "Resumed a subagent" },
  wait: { action: "manage", title: "Waited for subagents" },
  closeAgent: { action: "manage", title: "Closed a subagent" },
  interruptAgent: { action: "manage", title: subagentTitle.stopped() },
  listAgents: { action: "manage", title: subagentTitle.listed },
};

const SUBAGENT_EVENTS: Record<
  string,
  { action: SubagentAction; title: string }
> = {
  started: { action: "invoke", title: subagentTitle.started() },
  interacted: { action: "message", title: subagentTitle.messaged() },
  interrupted: { action: "manage", title: subagentTitle.stopped() },
  completed: { action: "manage", title: "A subagent finished" },
};

const DIFF_LINE_TYPES: Record<string, DiffLine["type"]> = {
  "+": "add",
  "-": "remove",
  "@": "hunk",
};

/** `done` tells how far an item is that has no status of its own. */
export function toActivity(item: ThreadItem, done: boolean): Activity[] {
  const status =
    "status" in item ? STATUSES[item.status] : done ? "done" : "running";
  const one = (activity: ActivityItem): Activity[] => [
    { id: item.id, item: { ...activity, status } },
  ];

  switch (item.type) {
    case "agentMessage":
      return item.text.trim()
        ? one({ kind: "agent_message", text: item.text })
        : [];
    case "reasoning": {
      const reasoning = item.summary.join("\n\n");
      return reasoning.trim()
        ? one({ kind: "agent_message", text: "", reasoning })
        : [];
    }
    case "commandExecution":
      return one({
        kind: "command",
        command: withoutShell(item.command),
        cwd: item.cwd,
        output: limitText(item.aggregatedOutput ?? "") || undefined,
        exitCode: item.exitCode ?? undefined,
      });
    case "fileChange":
      return item.changes.map((change, index) => ({
        id: `${item.id}/${index}`,
        item: { ...fileItem(change), status },
      }));
    case "mcpToolCall":
      return one(toolLine.use(item.tool, item.server));
    case "dynamicToolCall":
      return one(toolLine.use(item.tool));
    case "webSearch":
      return one(webSearch(item));
    case "imageView":
      return one(toolLine.read(item.path));
    case "collabAgentToolCall":
      return one(subagentCall(item));
    case "subAgentActivity":
      return one(subagentEvent(item));
    default:
      return [];
  }
}

// ── Files ──

export function fileItem({ path, kind, diff }: FileChange): FileChangeItem {
  const change = { kind: "file_change", path } as const;
  switch (kind.type) {
    case "add":
      return {
        ...change,
        operation: "create",
        description: fileWord("create"),
        diff: wholeFile(diff, "add"),
      };
    case "delete":
      return {
        ...change,
        operation: "delete",
        description: fileWord("delete"),
        diff: wholeFile(diff, "remove"),
      };
    case "update":
      return kind.move_path
        ? {
            ...change,
            path: kind.move_path,
            operation: "move",
            description: `${fileWord("move")} from ${path}`,
            diff: hunks(diff.replace(/\n\nMoved to: .*$/, "")),
          }
        : {
            ...change,
            operation: "edit",
            description: fileWord("edit"),
            diff: hunks(diff),
          };
  }
}

function wholeFile(text: string, type: "add" | "remove"): DiffLine[] {
  return limitDiff(splitLines(text).map((line) => ({ type, text: line })));
}

function hunks(diff: string): DiffLine[] {
  return limitDiff(
    splitLines(diff)
      // "\ No newline at end of file" is not part of the file.
      .filter((line) => !line.startsWith("\\"))
      .map((line) => {
        const type = DIFF_LINE_TYPES[line[0]] ?? "context";
        const text =
          type === "hunk" ? line.replace(/^@@ ?| ?@@$/g, "") : line.slice(1);
        return { type, text };
      }),
  );
}

function splitLines(text: string): string[] {
  return text ? text.replace(/\n$/, "").split("\n") : [];
}

// ── Tools ──

function webSearch({ query, action }: ItemOf<"webSearch">): ToolItem {
  if (action?.type === "openPage" && action.url)
    return toolLine.open(action.url);
  if (action?.type === "findInPage" && action.pattern) {
    const page = action.url ? code(action.url) : "a page";
    return line("web", `Searched for ${code(action.pattern)} on ${page}`);
  }
  return toolLine.searchWeb(query);
}

// ── Subagents ──

function subagentCall(item: ItemOf<"collabAgentToolCall">): SubagentItem {
  const { action, title } = SUBAGENT_TOOLS[item.tool] ?? {
    action: "manage",
    title: subagentTitle.managed,
  };
  const label = action === "invoke" ? "Instructions" : "Message";
  const answers = Object.values(item.agentsStates).map(
    ({ message }) => message,
  );
  return {
    kind: "subagent",
    action,
    title,
    agents: [
      {
        role: "Subagent",
        typeName: "subagent",
        model: item.model || undefined,
        details: [
          { label, text: item.prompt },
          ...answers.map((text) => ({ label: "Answer", text })),
        ].flatMap(({ label, text }) =>
          text ? [{ label, text: limitText(text) }] : [],
        ),
      },
    ],
  };
}

function subagentEvent({
  kind,
  agentPath,
  model,
}: ItemOf<"subAgentActivity">): SubagentItem {
  const { action, title } = SUBAGENT_EVENTS[kind] ?? {
    action: "manage",
    title: subagentTitle.managed,
  };
  return {
    kind: "subagent",
    action,
    title,
    agents: [
      {
        role: agentPath.split("/").at(-1) || "Subagent",
        typeName: "subagent",
        model: model ?? undefined,
        details: [],
      },
    ],
  };
}
