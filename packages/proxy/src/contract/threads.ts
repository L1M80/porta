/**
 * Shared threads: one transcript for the human and any number of agents.
 *
 * The server is the only writer. Every change is a numbered event, and most
 * events carry the whole new value ("saved"), so applying one twice is safe.
 */

import type { AccessLevel, ProjectRef, SessionRef } from "./agents.js";
import type { ApprovalRequest } from "./approvals.js";
import type { ActivityItem } from "./items.js";
import type { RunError, TokenUsage } from "./runs.js";
import type { Artifact, WorkTask } from "./work.js";

// ── Participants ──

export interface ParticipantAgent {
  environmentId: string;
  adapterId: string;
  /** Missing until the agent's first run creates the session. */
  nativeSessionId?: string;
  /** Working directory on the agent's machine. */
  cwd?: string;
  model?: string;
  /** Per participant; omitted to use the agent's own model settings. */
  effort?: string;
  access: AccessLevel;
  /** At most one active participant. The other agents then review. */
  driver?: boolean;
  /** A separate choice by the human, never implied by Full access. */
  fullAccessInDiscussion?: boolean;
  /**
   * Last turn the session had when it was invited. That turn and earlier ones
   * stay in the agent's session and are not part of the thread.
   */
  joinedAfterTurn?: string;
}

export interface Participant {
  id: string;
  kind: "human" | "agent";
  name: string;
  /** Written after "@" to address this participant. Unique in the thread. */
  handle: string;
  joinedAt: string;
  /** Place of a later invitation in the thread, independent of the clock. */
  joinedSeq?: number;
  /** Set when the participant was removed. Their messages stay. */
  leftAt?: string;
  /** Only for kind "agent". */
  agent?: ParticipantAgent;
}

// ── Messages ──

export interface MessageReply {
  messageId: string;
  /** The passage being answered. */
  quote?: string;
}

/** GET /api/threads/:id/images/:imageId returns the picture itself. */
export interface MessageImage {
  /** Made from its content, so the same picture always has the same ID. */
  id: string;
  mimeType: string;
  bytes: number;
}

export interface Message {
  id: string;
  /** Work this exchange belongs to, independent of who may read it. */
  taskId?: string;
  /** Position in the shared order. */
  seq: number;
  /** Place in that order at which its text changed last, if it ever did. */
  changedSeq?: number;
  authorId: string;
  /** Markdown. Empty when the message only has pictures. */
  text: string;
  images?: MessageImage[];
  /** How many more it had, when Porta could not copy them from a session. */
  missingImages?: number;
  createdAt: string;
  /** Agents asked to answer this message. */
  to: string[];
  /** The human asked whichever agent has something to say. Then `to` is empty. */
  toAnybody?: boolean;
  /** A single round of optional replies, not a request for every recipient. */
  volunteers?: boolean;
  /** Runs this open message was meant to update, without assigning a reply. */
  liveFor?: string[];
  /**
   * Agents that may see this message, apart from its author. A message is
   * never passed to an agent that is not listed here.
   */
  audience: string[];
  replyTo?: MessageReply;
  /** The run that produced it. */
  runId?: string;
  /** A public update, not the final answer or an instruction to a teammate. */
  progress?: boolean;
  clientMessageId?: string;
  /** "interrupted" marks text from a run that did not finish. */
  status: "complete" | "interrupted";
  /**
   * Set when the message comes from an agent's own history instead of being
   * written in Porta. For example a turn made in the desktop client.
   */
  native?: { participantId: string; turnId: string };
}

// ── Runs ──

export type RunStatus =
  | "queued"
  | "running"
  /** Waiting for the human to answer an approval. */
  | "waiting"
  | "completed"
  | "failed"
  | "canceled"
  /** Porta lost track of it, and has not found out yet how it ended. */
  | "interrupted";

/** One turn of one agent. */
export interface Run {
  id: string;
  /** Confirmed quota failure that caused this reassignment. */
  takeoverOf?: string;
  /** Structured parts of an agent's submitted report. Never a user instruction. */
  handoff?: {
    decisions?: string[];
    artifacts?: string[];
    openQuestions?: string[];
  };
  participantId: string;
  status: RunStatus;
  /** The group message whose bids order these replies. Shared by bids and answers. */
  roundId?: string;
  /** The message this run answers. */
  triggerId: string;
  /** True when Porta started it in a discussion, not a question of the human. */
  automatic: boolean;
  /** The discussion in which Porta started it. Its tokens count there. */
  discussionId?: string;
  /** Identifies the exact goal this turn received, even if edited mid-turn. */
  goalMessageId?: string;
  /** A conversation beside this goal, not an assignment or a verdict on it. */
  duringGoal?: string;
  /** Missing for ordinary discussion turns and bids. */
  goalStep?: "progress" | "verify";
  /** Nobody asked the agent. It could join in, or say nothing. */
  optional?: boolean;
  /** An unsent reservation put on hold, not a turn the user stopped. */
  shelved?: boolean;
  /**
   * Porta only asked how much the agent wants to speak. From 0 to 1, as soon as
   * it has said so.
   */
  bid?: {
    confidence?: number;
    /** The result arrived after this round had given up on the vote. */
    ignored?: true;
  };
  /** What the agent may do. Decided when the run starts. */
  access: AccessLevel;
  /** The assignment in force when this turn began. */
  role?: "driver" | "reviewer";
  /** A manual assignment or one task claimed for the current goal. */
  taskId?: string;
  taskRevision?: number;
  /** The native client confirmed a live turn it can accept input on. */
  canSteer?: boolean;
  /** Reserved before sending. An uncertain receipt must never be replayed. */
  steers?: {
    messageId: string;
    promptId: string;
    /** For matching inputs in a session without native prompt IDs. */
    inputKey?: string;
    status: "sending" | "accepted" | "unknown";
    /** The native turn picked up this input. Not proof of a change. */
    started?: true;
  }[];
  /** A queued correction waits for this specific turn to stop. */
  continueAfter?: string;
  /** User requests that came too late to be included in this answer. */
  missedMessageIds?: string[];
  /** First public progress report. It never requests a handoff. */
  acknowledgement?: string;
  /** When the report was shared with other speakers, show it only there. */
  progressId?: string;
  /**
   * Messages handed to the agent in this run. While it is queued, only the
   * questions that wait for it.
   */
  messageIds: string[];
  createdAt: string;
  startedAt?: string;
  /** Place in the shared order at which it started. */
  startedSeq?: number;
  /** When the agent was told to stop. It can take a while until it does. */
  stopRequestedAt?: string;
  finishedAt?: string;
  /**
   * The session of this turn, as soon as it is known. A new one is the agent's
   * own only once it has taken the prompt.
   */
  nativeSessionId?: string;
  /** Set once the agent has taken the prompt. It is never sent again. */
  nativeTurnId?: string;
  /** The message the run posted to the thread. */
  replyId?: string;
  error?: RunError;
  /**
   * What the human should know while the run goes on, such as what the agent
   * waits for. Gone when the run has ended.
   */
  hint?: string;
  /** Something worth knowing that did not stop the run. */
  notice?: string;
  usage?: TokenUsage;
  /** How many activity items the run recorded. Set when it ends. */
  steps?: number;
  counts?: ActivityCounts;
  /** The run this one repeats, when the human asked for a retry. */
  retryOf?: string;
}

export interface ActivityCounts {
  commands?: number;
  changes?: number;
  delegations?: number;
}

export interface RunActivity {
  /** Unique within the run. A later event with the same ID replaces it. */
  id: string;
  runId: string;
  item: ActivityItem;
}

// ── Approvals ──

export type ApprovalStatus =
  | "pending"
  | "allowed"
  | "denied"
  | "answered"
  /** The run ended first, or the request was settled in another client. */
  | "expired";

export interface ThreadApproval {
  id: string;
  runId: string;
  participantId: string;
  request: ApprovalRequest;
  status: ApprovalStatus;
  requestedAt: string;
  resolvedAt?: string;
  /**
   * The human who answered it in Porta. Missing when Porta only has the word of
   * the agent's machine for the answer.
   */
  resolvedBy?: string;
  /** Label of the chosen option, for the record. */
  resolution?: string;
}

// ── Agent-to-agent discussion ──

export type DiscussionEndReason =
  | "stopped"
  | "turn_limit"
  | "time_limit"
  | "goal_verified"
  | "team_changed"
  | "token_budget"
  /** The human removed an agent, and only one was left. */
  | "too_few_agents";

/** While active, agents may start each other by mention or quote. */
export interface Discussion {
  id: string;
  /** Unavailable participants, by the failed run that reported their limit. */
  quota?: Record<string, { runId: string; resetAt?: string }>;
  /**
   * Agents also join in when nobody asked them. This goes on until the human
   * ends it or a whole-discussion limit is reached. With just a turn cap
   * and no goal, turns and tokens count from the human's last message.
   * Only turns in which an agent said something count as turns here.
   */
  open?: boolean;
  /** Speak in join order instead of by mention or by bid. */
  roundRobin?: boolean;
  status: "active" | "paused" | "ended";
  startedAt: string;
  endedAt?: string;
  endReason?: DiscussionEndReason;
  /** The team may set a goal from a human request unless this is false. */
  autoGoals?: boolean;
  /** A shared goal is pursued until a second agent verifies it. */
  goal?: string;
  /** Only the original team may receive the goal in an automatic prompt. */
  goalState?: {
    team: string[];
    /** The original human request. Stable across refinements of an auto goal. */
    messageId?: string;
    /** An agent summarized this request; it is not a new human message. */
    auto?: { runId: string; agentId: string; requestId: string };
    /** A fallback or verifier, independent of the queue of direct questions. */
    checkpoint?: { participantId: string; messageId: string };
    checking: boolean;
    unclear?: boolean;
  };
  /** Goals can combine both limits, or use neither. */
  maxTurns?: number;
  durationMinutes?: number;
  /** Server-set absolute deadline. Pausing or posting does not extend it. */
  endsAt?: string;
  /** Automatic runs only. Runs the human starts are free. */
  turnsUsed: number;
  /** No new automatic run starts once this many tokens are used. */
  tokenBudget?: number;
  /**
   * An agent that wants to speak less than this stays silent, from 0 to 1. Left
   * out, it is 0.3.
   */
  minConfidence?: number;
  tokensUsed: number;
  /** True when part of `tokensUsed` is an estimate or missing. */
  tokensEstimated?: boolean;
  /** Why Porta paused it, when the human did not. */
  note?: string;
  /** The speaking policy stays on after restart. Only new conversation runs;
   * the old checkpoint and handoffs require an explicit resume. */
  restart?: {
    through: number;
    goal?: boolean;
    waiting: { participantId: string; messageId: string }[];
    offerId?: string;
  };
  /** An earlier ballot or rotation explicitly resumed after newer posts. */
  resumeOfferId?: string;
  /** Automatic turns that wait for their moment, or for a resume. */
  waiting: { participantId: string; messageId: string }[];
}

// ── Threads ──

export interface Thread {
  id: string;
  title: string;
  project?: ProjectRef;
  createdAt: string;
  updatedAt: string;
  participants: Participant[];
  discussion?: Discussion;
}

export interface ThreadSummary extends Thread {
  status: "idle" | "running" | "waiting";
  /** Native sessions that continue in this thread. */
  sessions: SessionRef[];
  lastMessage?: { authorId: string; preview: string; createdAt: string };
  /** Text around a search match. */
  snippet?: string;
  /** The stored thread cannot be read. It is never overwritten. */
  damaged?: string;
}

/** Text an agent is still writing. Never stored. */
export interface RunDraft {
  runId: string;
  text: string;
}

export interface ThreadSnapshot {
  thread: Thread;
  /** Absent on machines without task support. */
  tasks?: WorkTask[];
  artifacts?: Artifact[];
  /** Everything up to and including this event is in the snapshot. */
  seq: number;
  /** Oldest first. */
  messages: Message[];
  /** Older messages exist. Ask for them with `before`. */
  hasMoreMessages: boolean;
  /** Runs that belong to the messages above, plus every unfinished run. */
  runs: Run[];
  approvals: ThreadApproval[];
  /** Of unfinished runs only. Finished runs have an endpoint for it. */
  activity: RunActivity[];
  drafts: RunDraft[];
}

// ── Events ──

export type ThreadEventBody =
  | {
      type: "thread.saved";
      thread: Pick<Thread, "id" | "title" | "project" | "createdAt">;
    }
  | { type: "participant.saved"; participant: Participant }
  | { type: "task.saved"; task: WorkTask; clientTaskId?: string }
  | { type: "task.removed"; id: string }
  | { type: "artifact.saved"; artifact: Artifact }
  | { type: "artifact.removed"; id: string }
  | { type: "message.saved"; message: Message }
  /** The human let one agent see earlier messages. */
  | { type: "messages.shared"; participantId: string; messageIds: string[] }
  | { type: "run.saved"; run: Run }
  | { type: "approval.saved"; approval: ThreadApproval }
  | { type: "discussion.saved"; discussion: Discussion };

export type ThreadEvent = ThreadEventBody & {
  /** Starts at 1 and grows by exactly 1. */
  seq: number;
  /** When it was saved. For people who read the file. */
  at: string;
};

/** What the server sends over `/api/threads/:id/ws?after=<seq>`. */
export type ThreadFrame =
  | {
      /**
       * First frame. The events after the client's position follow, then the
       * activity and drafts of unfinished runs.
       */
      type: "ready";
      contractVersion: number;
      seq: number;
    }
  | {
      type: "event";
      event: ThreadEvent;
      /** An artifact may refer to work outside the client's loaded messages. */
      source?: { run: Run; approvals: ThreadApproval[] };
    }
  /** Not numbered. Sent again for every unfinished run after "ready". */
  | { type: "activity"; activity: RunActivity }
  | {
      /** Keep `offset` characters of the draft, then append `text`. */
      type: "draft";
      runId: string;
      offset: number;
      text: string;
    }
  /** The client's position is not in this thread. Load a new snapshot. */
  | { type: "reset" }
  | { type: "deleted" };
