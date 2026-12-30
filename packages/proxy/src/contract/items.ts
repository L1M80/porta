/** What an agent did, independent of which agent it was. */

import type { ApprovalRequest } from "./approvals.js";

export type ItemStatus =
  | "queued"
  | "pending"
  | "generating"
  | "running"
  | "waiting"
  | "done"
  | "failed"
  | "canceled"
  | "interrupted"
  | "invalid";

interface ItemBase {
  status?: ItemStatus;
  /** ISO 8601. */
  createdAt?: string;
}

export interface Attachment {
  mimeType: string;
  /** Base64. */
  data: string;
}

export interface UserMessageItem extends ItemBase {
  kind: "user_message";
  /** Markdown. */
  text: string;
  attachments?: Attachment[];
  /** Set by the client that sent it, to match its optimistic copy. */
  clientMessageId?: string;
}

export interface AgentMessageItem extends ItemBase {
  kind: "agent_message";
  /** Markdown. Empty while the agent has only produced reasoning. */
  text: string;
  /** Reasoning or an implementation plan, shown apart from the answer. */
  reasoning?: string;
  /** For example "4.739s". */
  reasoningDuration?: string;
  /** Text to pin as the live plan while the agent works. */
  plan?: string;
  /** What went wrong, when the agent could not finish this. */
  error?: string;
}

export interface CommandItem extends ItemBase {
  kind: "command";
  command: string;
  cwd?: string;
  output?: string;
  exitCode?: number;
  /** Lets a later `command_output` item find this command. */
  commandId?: string;
  /** Present while the command waits for the human. */
  approval?: ApprovalRequest;
}

/** Output that arrived after its command. Update the command, show nothing. */
export interface CommandOutputItem extends ItemBase {
  kind: "command_output";
  commandId: string;
  output: string;
}

export type FileOperation = "create" | "edit" | "delete" | "move";

export interface DiffLine {
  type: "context" | "add" | "remove" | "hunk";
  text: string;
}

export interface FileChangeItem extends ItemBase {
  kind: "file_change";
  description: string;
  operation?: FileOperation;
  /** Path or file URI. */
  path?: string;
  diff?: DiffLine[];
}

export type SubagentAction = "invoke" | "define" | "manage" | "message";

export interface SubagentEntry {
  /**
   * The agent's own ID for the subagent, the same in every item about it.
   * Missing as long as the agent has not given one.
   */
  id?: string;
  role: string;
  typeName: string;
  model?: string;
  /**
   * How far the subagent got with this work. It can go on after the call, which
   * has a status of its own in the item. Missing when nobody knows.
   */
  status?: ItemStatus;
  details: {
    label: string;
    text: string;
    /** What the subagent answered when it was done. Markdown. */
    isResult?: boolean;
  }[];
}

/** One call. Several can be about the same subagent, such as a message to it. */
export interface SubagentItem extends ItemBase {
  kind: "subagent";
  action: SubagentAction;
  title: string;
  description?: string;
  agents: SubagentEntry[];
}

export type ToolCategory =
  "search" | "read" | "outline" | "inspect" | "list" | "web" | "other";

/** A tool call that needs one line, not a card of its own. */
export interface ToolItem extends ItemBase {
  kind: "tool";
  category: ToolCategory;
  /** Markdown, one line. */
  summary: string;
}

export interface ApprovalItem extends ItemBase {
  kind: "approval";
  request: ApprovalRequest;
}

/** Something went wrong in the agent itself. It can go on after it. */
export interface ErrorItem extends ItemBase {
  kind: "error";
  /** Written for the human. */
  message: string;
}

/** A native event with nothing to show. It keeps positions aligned. */
export interface HiddenItem extends ItemBase {
  kind: "hidden";
}

/** One position in an agent's own transcript. */
export type TranscriptItem =
  | UserMessageItem
  | AgentMessageItem
  | CommandItem
  | CommandOutputItem
  | FileChangeItem
  | SubagentItem
  | ToolItem
  | ApprovalItem
  | ErrorItem
  | HiddenItem;

/** Work an agent did during one run, before its final answer. */
export type ActivityItem =
  AgentMessageItem | CommandItem | FileChangeItem | SubagentItem | ToolItem;
