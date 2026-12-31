/**
 * The parts of the Codex app-server protocol that Porta uses, as of 0.177.
 *
 * `codex app-server generate-ts --experimental --out <folder>` writes all of it.
 */

export type RequestId = number | string;

/** What `account/read` returns. */
export interface Account {
  /** Null without a sign-in, which a model provider of the user's own needs not. */
  account: object | null;
  requiresOpenaiAuth: boolean;
}

// ── Sessions ──

export interface Thread {
  id: string;
  name: string | null;
  /** The first prompt. */
  preview: string;
  cwd: string;
  /** Unix seconds, like every time in this protocol. */
  createdAt: number;
  updatedAt: number;
  /** Set for a subagent, as long as Codex has its session open. */
  parentThreadId: string | null;
  status: { type: "notLoaded" | "idle" | "active" | "systemError" };
}

export interface Turn {
  id: string;
  rootTurnId?: string | null;
  status: "inProgress" | "completed" | "interrupted" | "failed";
  items: ThreadItem[];
  error: { message: string; codexErrorInfo?: unknown } | null;
  startedAt: number | null;
  /** Null for a turn that another process still runs, or that nobody ended. */
  completedAt: number | null;
}

export type SandboxPolicy =
  | { type: "readOnly"; networkAccess: boolean }
  | {
      type: "workspaceWrite";
      writableRoots: string[];
      networkAccess: boolean;
      excludeTmpdirEnvVar: boolean;
      excludeSlashTmp: boolean;
    }
  | { type: "dangerFullAccess" }
  | { type: "externalSandbox" };

/** What `thread/start` and `thread/resume` return. */
export interface OpenedThread {
  thread: Thread;
  cwd: string;
  model: string;
  reasoningEffort?: string | null;
  approvalPolicy: unknown;
  approvalsReviewer: string;
  sandbox: SandboxPolicy;
  /** The named rules behind `sandbox`, which cannot show all of them. */
  activePermissionProfile?: { id: string } | null;
  /** Only when the request asked for it. */
  initialTurnsPage?: { data: Turn[] } | null;
}

/** A prompt that waits until its session has nothing else to do. */
export interface QueuedPrompt {
  id: string;
  input: UserInput[];
  clientUserMessageId: string;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

// ── Items ──

export interface UserInput {
  type: string;
  text?: string;
  /** Of a picture. Codex can also have it under an ID, and then there is none. */
  url?: string;
  /** Of a file that was picked in Codex. */
  path?: string;
}

type CallStatus =
  "inProgress" | "completed" | "failed" | "declined" | "interrupted";

export type ThreadItem = { id: string } & (
  | {
      type: "userMessage";
      /** The `clientUserMessageId` of the client that sent it. */
      clientId: string | null;
      content: UserInput[];
      /** When Codex got it, in milliseconds. Older versions did not note it. */
      startedAtMs?: number | null;
    }
  | {
      type: "agentMessage";
      text: string;
      /** Older models do not say what a message is. */
      phase: "commentary" | "partial_answer" | "final_answer" | null;
    }
  | { type: "plan"; text: string }
  | { type: "reasoning"; summary: string[] }
  | {
      type: "commandExecution";
      command: string;
      cwd: string;
      status: CallStatus;
      aggregatedOutput: string | null;
      exitCode: number | null;
    }
  | { type: "fileChange"; status: CallStatus; changes: FileChange[] }
  | {
      type: "mcpToolCall";
      server: string;
      tool: string;
      status: CallStatus;
    }
  | {
      type: "dynamicToolCall";
      tool: string;
      status: CallStatus;
    }
  | {
      type: "webSearch";
      query: string;
      action: {
        type: string;
        query?: string | null;
        queries?: string[] | null;
        url?: string | null;
        pattern?: string | null;
      } | null;
    }
  | { type: "imageView"; path: string }
  | {
      type: "collabAgentToolCall";
      tool: string;
      status: CallStatus;
      prompt: string | null;
      model: string | null;
      receiverThreadIds?: string[];
      agentsStates: Record<string, { status: string; message: string | null }>;
    }
  | {
      type: "subAgentActivity";
      kind: string;
      agentThreadId?: string;
      /** A name such as "/root/review". */
      agentPath: string;
      model: string | null;
    }
);

export interface FileChange {
  path: string;
  kind: { type: "add" | "delete" | "update"; move_path?: string | null };
  /** The whole file when it was added or deleted, else unified hunks. */
  diff: string;
}

export interface Model {
  model: string;
  displayName: string;
  description: string;
  supportedReasoningEfforts?: { reasoningEffort: string }[];
  /** Codex uses it when the user's settings name none. */
  isDefault: boolean;
}

export interface TokenCount {
  /** Includes what came from the cache. */
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

// ── What the server sends ──

interface UsageWindow {
  usedPercent: number;
  resetsAt: number | null;
}

export type Notification =
  | {
      method: "account/rateLimits/updated";
      params: {
        rateLimits: {
          primary?: UsageWindow | null;
          secondary?: UsageWindow | null;
        };
      };
    }
  | {
      method: "item/started" | "item/completed";
      params: { threadId: string; turnId: string; item: ThreadItem };
    }
  | {
      method: "item/agentMessage/delta";
      params: {
        threadId: string;
        turnId: string;
        itemId: string;
        delta: string;
      };
    }
  | {
      method: "thread/tokenUsage/updated";
      params: {
        threadId: string;
        turnId: string;
        /** `total` is for the whole session, `last` for one request to the model. */
        tokenUsage: { total: TokenCount; last: TokenCount };
      };
    }
  | {
      method: "turn/started" | "turn/completed";
      params: { threadId: string; turn: Turn };
    }
  | {
      method: "serverRequest/resolved";
      params: { threadId: string; requestId: RequestId };
    };

/** Codex waits for an answer to these. */
export type ServerRequest = { id: RequestId } & (
  | {
      method: "item/commandExecution/requestApproval";
      params: ForItem & {
        kind?: string;
        command?: string | null;
        cwd?: string | null;
        reason?: string | null;
        networkApprovalContext?: { host: string } | null;
        /** What this one command may do outside the sandbox. */
        additionalPermissions?: RequestedPermissions | null;
        availableDecisions?: unknown[] | null;
      };
    }
  | {
      method: "item/fileChange/requestApproval";
      params: ForItem & {
        reason?: string | null;
        /** A folder to open for writing for the rest of the session. */
        grantRoot?: string | null;
      };
    }
  | {
      method: "item/permissions/requestApproval";
      params: ForItem & {
        cwd: string;
        reason: string | null;
        permissions: RequestedPermissions;
      };
    }
  | {
      method: "item/tool/requestUserInput";
      params: ForItem & {
        questions: {
          id: string;
          question: string;
          /** Text of the person's own is allowed too. */
          isOther: boolean;
          isSecret: boolean;
          options: { label: string; description: string }[] | null;
        }[];
      };
    }
  | {
      method: "mcpServer/elicitation/request";
      params: InThread & Elicitation;
    }
);

interface InThread {
  /** Can be a subagent's session. */
  threadId: string;
}

/** Codex has told about this item before it asks. */
interface ForItem extends InThread {
  itemId: string;
}

export interface RequestedPermissions {
  network: { enabled: boolean | null } | null;
  fileSystem: {
    /** From before there were `entries`, which repeat these. */
    read?: string[] | null;
    write?: string[] | null;
    entries?: {
      access: string;
      path: { type: string; path?: string; pattern?: string; value?: unknown };
    }[];
  } | null;
}

export interface Elicitation {
  serverName: string;
  mode: string;
  message: string;
  /** For mode "url". */
  url?: string;
  /** For mode "form". */
  requestedSchema?: {
    properties?: Record<string, FormField>;
    required?: string[];
  };
  /** Set by Codex when it asks for itself whether a tool may run. */
  _meta: {
    codex_approval_kind?: string;
    persist?: string[];
    tool_name?: string;
    tool_params?: unknown;
  } | null;
}

export interface FormField {
  type: string;
  title?: string;
  description?: string;
  enum?: string[];
  oneOf?: { const: string; title: string }[];
  items?: { enum?: string[]; anyOf?: { const: string; title: string }[] };
}
