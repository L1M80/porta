/** Bodies of the REST endpoints for transcripts, agents and threads. */

import type {
  AccessLevel,
  AgentModels,
  AgentRef,
  EnvironmentInfo,
  NativeSession,
  ProjectRef,
} from "./agents.js";
import type { ApprovalResponse } from "./approvals.js";
import type { Attachment, TranscriptItem } from "./items.js";
import type {
  Discussion,
  Message,
  MessageReply,
  Participant,
  Run,
  RunActivity,
  ThreadApproval,
  ThreadSnapshot,
  ThreadSummary,
} from "./threads.js";

// ── One agent's own transcript ──

/** GET /api/conversations/:id/items */
export interface TranscriptPage {
  contractVersion: number;
  offset: number;
  items: TranscriptItem[];
  /** Length of the whole transcript, when the request asked for its tail. */
  total?: number;
}

/**
 * What the server sends over `/api/conversations/:id/ws?contract=1`.
 *
 * The client says with `{ type: "sync", fromOffset }` where its items end. From
 * then on, it gets the items that change. They replace everything from their
 * offset on.
 */
export type TranscriptFrame =
  | { type: "ready"; contractVersion: number; stepCount: number }
  | { type: "status"; running: boolean }
  | { type: "items"; offset: number; items: TranscriptItem[] };

/** POST /api/conversations/:id/approvals */
export interface RespondToConversationApproval {
  approvalId: string;
  response: ApprovalResponse;
}

// ── Agents, environments and sessions ──

/** GET /api/environments */
export interface EnvironmentsResponse {
  environments: EnvironmentInfo[];
  /** Why machines are missing, when Porta cannot read the list of them. */
  problem?: string;
}

/** GET /api/environments/:environmentId/agents/:adapterId/models */
export type AgentModelsResponse = AgentModels;

/** POST /api/environments */
export interface AddEnvironmentRequest {
  name: string;
}

export interface AddEnvironmentResponse {
  environment: EnvironmentInfo;
  /** Shown once. The server keeps only a hash. */
  token: string;
}

/** GET /api/sessions?project=&q=&environment=&agent=&limit= */
export interface SessionsResponse {
  sessions: NativeSession[];
  /** Agents that could not answer. The list is incomplete without them. */
  problems: (AgentRef & { message: string })[];
  /** More sessions match than were returned or searched. */
  truncated: boolean;
}

// ── Projects on the machine running Porta ──

/** A folder kept in the sidebar even before it has any threads. */
export interface FolderProject {
  id: string;
  name: string;
  path: string;
  uri: string;
}

/** POST /api/projects and /api/projects/browse */
export interface ProjectFolderRequest {
  path: string;
}

/** One level only. There are no files in the list. */
export interface FolderListing {
  path: string;
  parent?: string;
  folders: { name: string; path: string }[];
  truncated: boolean;
}

// ── Threads ──

/** GET /api/threads?q= */
export interface ThreadsResponse {
  threads: ThreadSummary[];
  /** Included in the sidebar list, not in search results or on older servers. */
  projects?: FolderProject[];
  projectProblem?: string;
}

export interface AgentInvite extends AgentRef {
  driver?: boolean;
  /** Continue this session. Leave it out to start a new one. */
  nativeSessionId?: string;
  /** Project directory for a new session. */
  cwd?: string;
  model?: string;
  effort?: string;
  /** The agent's usual level unless chosen explicitly. */
  access?: AccessLevel;
}

/**
 * POST /api/threads
 *
 * Creating a thread for a session that already has one returns that thread.
 */
export interface CreateThreadRequest {
  title?: string;
  project?: ProjectRef;
  agents: AgentInvite[];
  /** Posted right after the thread is created. */
  message?: PostMessageRequest;
}

export interface CreateThreadResponse {
  thread: ThreadSummary;
  created: boolean;
}

/** GET /api/threads/:id?limit=&from=<seq> */
export type ThreadResponse = ThreadSnapshot & { contractVersion: number };

/** GET /api/threads/:id/messages?before=<seq>&limit= */
export interface MessagesPage {
  messages: Message[];
  hasMoreMessages: boolean;
  runs: Run[];
  approvals: ThreadApproval[];
}

/** GET /api/threads/:id/runs/:runId/activity */
export interface RunActivityResponse {
  activity: RunActivity[];
}

/** PATCH /api/threads/:id */
export interface UpdateThreadRequest {
  title: string;
}

/** POST /api/threads/:id/messages */
export interface PostMessageRequest {
  /** Can be empty when there are pictures. */
  text: string;
  /** PNG, JPEG, GIF or WebP. */
  images?: Attachment[];
  /** Sending the same ID again returns the stored message. */
  clientMessageId: string;
  /**
   * Agents that should answer. An empty list posts a note nobody answers.
   * Left out, Porta uses the mentions, then the agent being replied to, then
   * the Driver or the only agent. The first unaddressed message is for all.
   */
  to?: string[];
  /** Ask Everyone independently instead of ordering their replies. */
  parallel?: boolean;
  /** Invite willing agents to answer in order, waiting for each final reply. */
  volunteers?: boolean;
  replyTo?: MessageReply;
  /** Only affect runs the user actually saw. Otherwise enqueue as usual. */
  followUp?: { mode: "steer" | "interrupt"; runIds: string[] };
}

export interface PostMessageResponse {
  message: Message;
}

/** Which earlier messages a new participant gets to see. */
export type ShareSelection =
  /** The conversation here, excluding turns imported from native clients. */
  | { mode: "thread" }
  | { mode: "none" }
  | { mode: "all" }
  | { mode: "selected"; messageIds: string[] };

/** POST /api/threads/:id/participants */
export interface InviteRequest extends AgentInvite {
  share: ShareSelection;
}

/** Answers an invitation and PATCH /api/threads/:id/participants/:participantId */
export interface ParticipantResponse {
  participant: Participant;
}

/** PATCH /api/threads/:id/participants/:participantId */
export interface UpdateParticipantRequest {
  access?: AccessLevel;
  driver?: boolean;
  fullAccessInDiscussion?: boolean;
  /** Null returns to the agent's own default. */
  model?: string | null;
  /** Null clears the override. Changing models also resets it unless supplied. */
  effort?: string | null;
}

/** POST /api/threads/:id/participants/:participantId/share */
export interface ShareMessagesRequest {
  messageIds: string[];
}

/** POST /api/threads/:id/runs/:runId/retry */
export interface RetryRunResponse {
  run: Run;
}

/** POST /api/threads/:id/approvals/:approvalId */
export interface RespondToApprovalRequest {
  response: ApprovalResponse;
}

/** What the human sets. What is left out has no limit, or its usual value. */
export type DiscussionSettings = Pick<
  Discussion,
  | "open"
  | "roundRobin"
  | "autoGoals"
  | "goal"
  | "maxTurns"
  | "durationMinutes"
  | "tokenBudget"
  | "minConfidence"
>;

/** POST /api/threads/:id/discussion */
export type DiscussionRequest =
  | ({ action: "start" } & DiscussionSettings)
  /** Goes on with other settings. What was used so far still counts. */
  | ({ action: "change" } & DiscussionSettings)
  | { action: "pause" }
  /** Switch a paused discussion on without running the old queue. */
  | { action: "newMessages" }
  | { action: "resume" }
  /** Resume only the work held across a restart, not a later manual pause. */
  | { action: "resumePrevious" }
  | { action: "stop" };
