/** Turns what Codex did into Porta's activity items. */

import { basename } from "node:path";
import type {
  ActivityItem,
  DiffLine,
  FileChangeItem,
  ItemStatus,
  SubagentAction,
  SubagentItem,
} from "../../contract/index.js";
import type { FileChange, ThreadItem } from "./protocol.js";
import { limitText, MAX_TEXT, withoutShell } from "./text.js";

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
  spawnAgent: { action: "invoke", title: "Subagent Invoked" },
  sendInput: { action: "message", title: "Message to Subagent" },
  sendMessage: { action: "message", title: "Message to Subagent" },
  followupTask: { action: "message", title: "Message to Subagent" },
  resumeAgent: { action: "manage", title: "Resume Subagent" },
  wait: { action: "manage", title: "Wait for Subagents" },
  closeAgent: { action: "manage", title: "Close Subagent" },
  interruptAgent: { action: "manage", title: "Stop Subagent" },
  listAgents: { action: "manage", title: "List Subagents" },
};

const SUBAGENT_EVENTS: Record<
  string,
  { action: SubagentAction; title: string }
> = {
  started: { action: "invoke", title: "Subagent Invoked" },
  interacted: { action: "message", title: "Message to Subagent" },
  interrupted: { action: "manage", title: "Stop Subagent" },
  completed: { action: "manage", title: "Subagent Finished" },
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
        item: { ...fileChange(change), status },
      }));
    case "mcpToolCall":
      return one({
        kind: "tool",
        category: "other",
        summary: `Used ${code(item.tool)} from ${code(item.server)}`,
      });
    case "dynamicToolCall":
      return one({
        kind: "tool",
        category: "other",
        summary: `Used ${code(item.tool)}`,
      });
    case "webSearch":
      return one({ kind: "tool", category: "web", summary: webSummary(item) });
    case "imageView":
      return one({
        kind: "tool",
        category: "read",
        summary: `Viewed ${code(basename(item.path))}`,
      });
    case "collabAgentToolCall":
      return one(subagentCall(item));
    case "subAgentActivity":
      return one(subagentEvent(item));
    default:
      return [];
  }
}

// ── Files ──

function fileChange({ path, kind, diff }: FileChange): FileChangeItem {
  const change = { kind: "file_change", path } as const;
  switch (kind.type) {
    case "add":
      return {
        ...change,
        operation: "create",
        description: "Created",
        diff: wholeFile(diff, "add"),
      };
    case "delete":
      return {
        ...change,
        operation: "delete",
        description: "Deleted",
        diff: wholeFile(diff, "remove"),
      };
    case "update":
      return kind.move_path
        ? {
            ...change,
            path: kind.move_path,
            operation: "move",
            description: `Moved from ${path}`,
            diff: hunks(diff.replace(/\n\nMoved to: .*$/, "")),
          }
        : {
            ...change,
            operation: "edit",
            description: "Edited",
            diff: hunks(diff),
          };
  }
}

function wholeFile(text: string, type: "add" | "remove"): DiffLine[] {
  return limitLines(splitLines(text).map((line) => ({ type, text: line })));
}

function hunks(diff: string): DiffLine[] {
  return limitLines(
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

function limitLines(lines: DiffLine[]): DiffLine[] {
  let room = MAX_TEXT;
  const kept = lines.filter(({ text }) => (room -= text.length + 1) >= 0);
  const left = lines.length - kept.length;
  return left > 0
    ? [
        ...kept,
        {
          type: "context",
          text: `… ${left.toLocaleString("en")} lines left out …`,
        },
      ]
    : kept;
}

// ── Tools ──

function webSummary({ query, action }: ItemOf<"webSearch">): string {
  if (action?.type === "openPage" && action.url)
    return `Opened ${code(action.url)}`;
  if (action?.type === "findInPage" && action.pattern) {
    return `Looked for ${code(action.pattern)} on ${code(action.url ?? "a page")}`;
  }
  return query ? `Searched the web for ${code(query)}` : "Searched the web";
}

/** A backtick or a line break in the text would end the Markdown code. */
function code(text: string): string {
  return `\`${text.replace(/[`\s]+/g, " ").trim()}\``;
}

// ── Subagents ──

function subagentCall(item: ItemOf<"collabAgentToolCall">): SubagentItem {
  const { action, title } = SUBAGENT_TOOLS[item.tool] ?? {
    action: "manage",
    title: "Manage Subagents",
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
    title: "Subagent",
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
