import type {
  ApprovalItem,
  Attachment,
  CommandItem,
  ErrorItem,
  FileChangeItem,
  SubagentItem,
  ToolItem,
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

/** Calls of tools with nothing in between. They share a card. */
export interface ToolCalls {
  kind: "tools";
  calls: ToolItem[];
}

/** What stands between the messages. */
export type CardItem =
  | ApprovalItem
  | CommandItem
  | ErrorItem
  | FileChangeItem
  | SubagentItem
  | ToolCalls;

interface EntryBase {
  /** Position in the whole transcript. */
  stepIndex: number;
  /** ISO 8601. */
  createdAt?: string;
}

/** What an agent thinks before it goes on, often a plan. */
export interface Thoughts {
  /** Markdown. */
  text: string;
  /** For example "4.739s". */
  duration?: string;
  isPlan: boolean;
}

/** What the human or the agent said. An agent can also only have thought. */
export interface ChatMessage extends EntryBase {
  role: "user" | "assistant";
  /** Markdown. */
  content: string;
  attachments?: Attachment[];
  thoughts?: Thoughts;
}

/** What the agent did, or asks for. */
export interface ChatStep extends EntryBase {
  role: "system";
  item: CardItem;
}

export type ChatEntry = ChatMessage | ChatStep;

/** A model of Antigravity. */
export interface ModelInfo {
  label: string;
  modelOrAlias: { model: string };
  supportsImages: boolean;
  isRecommended: boolean;
  quotaInfo?: { remainingFraction: number };
}

/** "planning" makes Antigravity plan its work before it begins. */
export type PlannerType = "conversational" | "planning";

// ── Client Settings ──

export interface ClientSettings {
  /** Model ID used when the user hasn't explicitly picked one per-message. */
  defaultModel: string | null;
  /** Planner type used when the user hasn't explicitly picked one per-message. */
  defaultPlannerType: PlannerType;
  /** Enables browser notifications for run completion and approval requests. */
  browserNotificationsEnabled: boolean;
}
