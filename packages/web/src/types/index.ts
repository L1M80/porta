import type {
  AgentRef,
  ApprovalItem,
  Attachment,
  CommandItem,
  FileChangeItem,
  SubagentItem,
  ToolCategory,
} from "../contract";

export interface ConversationSummary {
  summary: string;
  stepCount: number;
  lastModifiedTime: string;
  trajectoryId: string;
  status: string;
  createdTime: string;
  workspaces: Workspace[];
  lastUserInputTime?: string;
  lastUserInputStepIndex?: number;
  projectName?: string;
}

export interface MediaAttachment {
  mimeType: string;
  inlineData: string; // base64 encoded
}

export interface Workspace {
  workspaceFolderAbsoluteUri?: string;
  gitRootAbsoluteUri?: string;
  repository?: {
    computedName?: string;
    gitOriginUrl?: string;
  };
  branchName?: string;
}

export interface ConversationsResponse {
  trajectorySummaries: Record<string, ConversationSummary>;
}

export interface HealthResponse {
  status: string;
  /** Missing on a server from before shared threads. */
  contractVersion?: number;
  proxy: { port: number; uptime: number };
  languageServers: {
    pid: number;
    httpsPort: number;
    workspaceId?: string;
    appDataDir?: string;
    source: string;
  }[];
}

export type ConversationStatus =
  | "CASCADE_RUN_STATUS_IDLE"
  | "CASCADE_RUN_STATUS_RUNNING"
  | "CASCADE_RUN_STATUS_ERROR";

/** An item that has a card of its own. */
export type CardItem =
  ApprovalItem | CommandItem | FileChangeItem | SubagentItem;

/** Normalized message for display */
export interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
  /** Position in the whole transcript. Negative when only this app has it. */
  stepIndex: number;
  /** Shown as a card in place of `content`. */
  item?: CardItem;
  attachments?: Attachment[];
  /** Extended thinking / chain-of-thought content */
  thinking?: string;
  /** Duration string e.g. "4.739s" */
  thinkingDuration?: string;
  /** Icon of a one-line system message */
  icon?: ToolCategory | "alert";
  /** Stable client-side identity for optimistic messages */
  optimisticId?: string;
  /** Local-only optimistic lifecycle state */
  optimisticState?: "unconfirmed" | "failed";
}

export type TargetApp = "all" | "antigravity" | "antigravity-ide";

// ── Client Settings ──

export interface ClientSettings {
  /** Model ID used when the user hasn't explicitly picked one per-message. */
  defaultModel: string | null;
  /** Planner type used when the user hasn't explicitly picked one per-message. */
  defaultPlannerType: "conversational" | "planning";
  /** Enables browser notifications for run completion and approval requests. */
  browserNotificationsEnabled: boolean;
  /** Target application engine filter (antigravity vs antigravity-ide vs all). */
  targetApp: TargetApp;
  /** Agent for new chats. Without one, the first that is ready. */
  newChatAgent?: AgentRef;
}
