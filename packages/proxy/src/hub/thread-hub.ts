/**
 * Owns the shared threads: their order, who takes part, what each agent gets to
 * see, and whose turn it is. It does not know how any agent works.
 *
 * Every change goes through `commit`, which writes it to disk before anybody
 * hears about it. JavaScript runs one thing at a time, so changes never overlap.
 * Code that waited for an agent must look at the state again afterwards.
 */

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import {
  driverOf,
  roleOf,
  turnAccess,
  usualAccess,
} from "../access-options.js";
import { keyOfUpdate } from "../adapters/live-input.js";
import { activityCounts } from "../activity-counts.js";
import { activityResult, sameSource } from "../artifacts.js";
import {
  stopUnconfirmed,
  toRunError,
  type AdapterRun,
  type AgentAdapter,
  type RunEvent,
  type RunListener,
  type RunResult,
  type SessionHistory,
  type SessionTurn,
} from "../adapters/types.js";
import type {
  AccessLevel,
  AgentInvite,
  ApprovalResponse,
  Artifact,
  ArtifactSource,
  PinArtifactRequest,
  Attachment,
  CreateThreadRequest,
  CreateThreadResponse,
  Discussion,
  DiscussionRequest,
  InviteRequest,
  Message,
  MessageImage,
  MessagesPage,
  Participant,
  PostMessageRequest,
  Run,
  RunActivity,
  RunError,
  SessionRef,
  ShareSelection,
  StartTaskRequest,
  TaskRequest,
  WorkTask,
  Thread,
  ThreadApproval,
  ThreadEvent,
  ThreadEventBody,
  ThreadFrame,
  ThreadSnapshot,
  ThreadSummary,
  TokenUsage,
  UpdateParticipantRequest,
} from "../contract/index.js";
import { CONTRACT_VERSION } from "../contract/version.js";
import {
  LOCAL_ENVIRONMENT_ID,
  type AgentDirectory,
} from "../environments/types.js";
import { hasInName } from "../name-search.js";
import { withTimeout } from "../with-timeout.js";
import {
  findMentions,
  findQuotedMessage,
  HUMAN_HANDLE,
  participantName,
} from "./addressing.js";
import { readResponse } from "./approval-response.js";
import { DataLock } from "./data-lock.js";
import { claimTask, invalidatedAssignments, taskChange } from "./tasks.js";
import { autoGoalFor, type AutoGoal } from "./auto-goal.js";
import {
  boardRefused,
  boardTools,
  mayPlan,
  reportedPlan,
} from "./task-tools.js";
import {
  outdatedAssignment,
  taskAfterRun,
  taskStatus,
  type TaskVerdict,
} from "./goal-board.js";
import { report } from "./goal.js";
import { unsafeActions } from "./quota.js";
import { sharedWork, workContext } from "./work-context.js";
import { handoffFor, handoffScope } from "./handoff.js";
import {
  followUpTargets,
  taskFor,
  missedQuestions,
  settleSteer,
  withoutLiveInput,
  type Steer,
} from "./follow-up.js";
import {
  changeDiscussion,
  discussionAfterQuestion,
  discussionAfterRestart,
  discussionAfterRun,
  discussionAfterUsage,
  discussionWithout,
  expiredDiscussion,
  nextTurn,
  openQuestion,
  stopConcerns,
} from "./discussion.js";
import {
  conflict,
  fromAdapter,
  HubError,
  invalid,
  notFound,
} from "./errors.js";
import {
  checkImages,
  imagesOf,
  mimeTypeOf,
  readImage,
  withoutImages,
  type CheckedImage,
} from "./images.js";
import { volunteerRound, voters, waitingForFloor } from "./floor.js";
import {
  bidFor,
  conversation,
  countedConfidence,
  newestFor,
  volunteers,
} from "./listeners.js";
import {
  finishedAfterAll,
  importTurns,
  lacksImages,
  oldestKnownTurn,
} from "./native-turns.js";
import {
  buildPrompt,
  canBatch,
  confidenceIn,
  isPass,
  questionIn,
  readableTitle,
  visibleDraft,
} from "./prompt.js";
import { isOffer, lastEnded } from "./run-outcome.js";
import { RunUsage } from "./run-usage.js";
import {
  HUMAN_ID,
  isGone,
  isLost,
  isUnfinished,
  mayRead,
  promptIdOf,
  sessionKey,
  sessionOf,
  ThreadState,
} from "./thread-state.js";
import { ThreadStore } from "./thread-store.js";

const MAX_MESSAGE_CHARS = 100_000;
/** What a picture costs, for agents that do not report their usage. */
const CHARS_PER_IMAGE = 4_000;
/** Turns copied into a thread when it is made from a session. */
const IMPORT_TURNS = 200;
/** Turns read when looking for news in a session: more while all are new. */
const REFRESH_TURNS = [20, 200, 2_000];
/** What a thread takes from one session. Nobody could read that much. */
const MAX_COPIED_CHARS = 64 * 1024 * 1024;
/** In characters, what even the shortest message costs. */
const MEMORY_PER_MESSAGE = 500;
/** Pictures only take up the disk. Beyond this, they count as missing. */
const MAX_COPIED_IMAGE_BYTES = 1024 * 1024 * 1024;
/** Events kept in memory for clients that reconnect. */
const RECENT_EVENTS = 500;

export interface HubTiming {
  /** Drafts are sent to clients at most this often. */
  draftMs: number;
  /** How long a canceled agent may take to stop. */
  cancelMs: number;
  /** How long to wait for a session's history. */
  readMs: number;
  /** The same for a session that joins a thread, which is read only once. */
  importMs: number;
  /** A session is not checked for news more often than this. */
  refreshMs: number;
  /** How soon to try again when the data folder cannot be used. */
  retryMs: number;
  /** What a run uses is not saved more often than this while it works. */
  usageMs: number;
  /** How often to look whether a session is free that another client uses. */
  busyMs: number;
  /** Time allowed for a group vote, not for the actual work. */
  bidMs: number;
  /** Unlike Everyone, a missing Volunteers vote costs the speaker its turn. */
  volunteerBidMs: number;
  /** Do not hold the conversation for a silent speaker indefinitely. */
  floorMs: number;
}

const DEFAULT_TIMING: HubTiming = {
  draftMs: 50,
  cancelMs: 15_000,
  readMs: 10_000,
  importMs: 30_000,
  refreshMs: 3_000,
  retryMs: 5_000,
  usageMs: 60_000,
  busyMs: 2_000,
  bidMs: 15_000,
  volunteerBidMs: 60_000,
  floorMs: 8_000,
};
/** Asking the agent itself takes more, so that is done less and less often. */
const MAX_BUSY_MS = 60_000;

/** What somebody wants to hear about who is not looking at the thread. */
export type ThreadNews = { thread: Thread } & (
  | { type: "asked"; approval: ThreadApproval }
  /** Nobody works any more, and this turn ended last. */
  | { type: "finished"; run: Run; reply?: Message }
);

export interface ThreadHubOptions {
  dataFolder: string;
  agents: AgentDirectory;
  onNews?: (news: ThreadNews) => void;
  timing?: Partial<HubTiming>;
}

/**
 * An agent that is done with a run says so this soon after it was found again.
 * One that takes longer is still at work.
 */
const LOOK_UP_MS = 10_000;

/** A run in progress, with the parts that are not worth an event each. */
interface LiveRun {
  handle?: AdapterRun;
  autoGoal?: AutoGoal;
  taskVerdict?: {
    outcome: TaskVerdict;
    planner: boolean;
    handoff?: Run["handoff"];
  };
  /** Ordered delivery. Even a very fast finish waits for pending receipts. */
  steering?: Promise<void>;
  /** Last board snapshot delivered to this live turn, never another session. */
  lastWork?: string;
  /** The reader knows that it goes out as soon as the session is free. */
  hasWaited?: boolean;
  /** The last look has found another client at work in the session. */
  wasInUse?: boolean;
  cancelRequested: boolean;
  /** Porta lost track of the run and is finding out how it went. */
  lookedUp: boolean;
  /** Since when Porta does not know, if it has asked before. */
  lostAt?: string;
  /** When the agent first said something about it, on a steady clock. */
  foundAt?: number;
  session?: { nativeSessionId: string; cwd?: string };
  draft: string;
  /** The part of the draft that clients already have. */
  sentDraft: string;
  draftTimer?: ReturnType<typeof setTimeout>;
  floorTimer?: ReturnType<typeof setTimeout>;
  released: boolean;
  cancelTimer?: ReturnType<typeof setTimeout>;
  /** Set while the run waits to be started, or to be tried again. */
  waitTimer?: ReturnType<typeof setTimeout>;
  /** How often the agent has said that another client uses its session. */
  refusals: number;
  /** How it ended, until that is on disk. */
  result?: RunResult;
  /** The result is Porta's own. The agent can still report a better one. */
  gaveUp: boolean;
  saveTimer?: ReturnType<typeof setTimeout>;
  /** What the reader should know once it has ended. */
  notice?: string;
  /** Answers that may not have reached the agent, by approval. */
  unconfirmed: Map<string, ThreadApproval[]>;
  /** Requests that the agent has closed, by its own ID. */
  closed: Set<string>;
  activity: Map<string, RunActivity>;
  usage: RunUsage;
  /** When the run began and its usage was last saved, on the same clock. */
  begunAt: number;
  usageSavedAt: number;
  promptChars: number;
}

/** What the last look at an agent's own session has shown. */
interface SeenSession {
  revision: string;
  /** Another client is at work in it. */
  isInUse: boolean;
  /** Turns that the agent's next run will not know. */
  beside: ReadonlySet<string>;
}

interface LiveThread {
  checkingReplacements?: boolean;
  id: string;
  state: ThreadState;
  recent: ThreadEvent[];
  subscribers: Set<(frame: ThreadFrame) => void>;
  live: Map<string, LiveRun>;
  /** Runs that Porta gave up on, while their agents may still report. */
  late: Map<string, LiveRun>;
  seen: Map<string, SeenSession>;
  /** Per participant: when its session was last checked, on a steady clock. */
  checkedAt: Map<string, number>;
  /** Runs that were looked up again since their agents were last away. */
  askedAgain: Set<string>;
  /** Runs that have ended since the last time when nobody worked. */
  justEnded: Set<string>;
  /** Ends a timed discussion even when the agents are quiet or paused. */
  deadlineTimer?: ReturnType<typeof setTimeout>;
  /** Set while a turn waits because it could not be saved. */
  retryTimer?: ReturnType<typeof setTimeout>;
}

const shortId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
const now = () => new Date().toISOString();

export class ThreadHub {
  private readonly dataFolder: string;
  private readonly store: ThreadStore;
  private readonly lock: DataLock;
  private readonly agents: AgentDirectory;
  private readonly onNews: ThreadHubOptions["onNews"];
  private readonly timing: HubTiming;
  private readonly threads = new Map<string, LiveThread>();
  private readonly damaged = new Map<string, string>();
  /** Which thread continues which native session. */
  private readonly bindings = new Map<string, string>();
  private problem: string | undefined = "Porta is still loading its threads.";
  private stopped = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private stopListening: (() => void) | undefined;

  constructor(options: ThreadHubOptions) {
    this.dataFolder = options.dataFolder;
    this.store = new ThreadStore(join(options.dataFolder, "threads"));
    this.lock = new DataLock(join(options.dataFolder, "server.lock"));
    this.agents = options.agents;
    this.onNews = options.onNews;
    this.timing = { ...DEFAULT_TIMING, ...options.timing };
  }

  // ── Lifecycle ──

  /**
   * Loads the threads and finds out how interrupted runs ended. Never rejects:
   * the rest of Porta works without threads, and this tries again by itself.
   */
  async start(): Promise<void> {
    if (this.stopped) return;
    try {
      if (existsSync(this.dataFolder) && !this.lockFolder()) return;
      await this.loadAll();
      if (this.stopped) return;
      this.problem = undefined;
      for (const thread of this.threads.values()) this.dropWaiting(thread);
    } catch (err) {
      this.lock.release();
      this.tryAgain(`Porta cannot use ${this.dataFolder}: ${messageOf(err)}`);
      return;
    }
    // Not before nothing is waiting any more: a run that ends starts the next.
    for (const thread of this.threads.values()) {
      this.watchDeadline(thread);
      for (const run of thread.state.unfinishedRuns()) this.lookUp(thread, run);
      this.reportRest(thread);
    }
    this.lookUpLostRuns(LOCAL_ENVIRONMENT_ID);
    // The other machines are there already, or follow when they connect.
    this.stopListening?.();
    this.stopListening = this.agents.onConnected((id) =>
      this.lookUpLostRuns(id),
    );
  }

  /**
   * Leaves the runs as they are. The next start asks the agents how they ended,
   * which is more reliable than what happens while everything shuts down. It
   * cannot ask them what they have used by now.
   */
  stop(): void {
    if (!this.problem) {
      for (const thread of this.threads.values()) {
        for (const [runId, live] of [...thread.live, ...thread.late])
          this.saveUsage(thread, runId, live);
      }
    }
    this.stopped = true;
    // Another server may use the folder from now on.
    this.problem = "Porta is stopping.";
    clearTimeout(this.retryTimer);
    this.stopListening?.();
    for (const thread of this.threads.values()) {
      clearTimeout(thread.deadlineTimer);
      for (const live of thread.live.values()) clearTimers(live);
      thread.live.clear();
      thread.late.clear();
      thread.subscribers.clear();
    }
    this.lock.release();
  }

  /** Returns false while another server has the folder. Then it tries again. */
  private lockFolder(): boolean {
    if (this.lock.acquire(() => this.onLockLost())) return true;
    this.tryAgain(
      `Another Porta server is using ${this.dataFolder}. Stop it, or set PORTA_DATA_DIR to another folder.`,
    );
    return false;
  }

  /**
   * Has to come before the first thing that is saved. Until then there is no
   * folder: who only has one-to-one chats needs none. Throws while another
   * Porta server holds it.
   */
  claimFolder(): void {
    this.assertAvailable();
    if (!this.lock.isHeld && !saved(() => this.lockFolder()))
      this.assertAvailable();
  }

  private tryAgain(problem: string): void {
    if (problem !== this.problem) console.error(`[threads] ${problem}`);
    this.problem = problem;
    this.retryTimer = setTimeout(() => void this.start(), this.timing.retryMs);
    this.retryTimer.unref();
  }

  private onLockLost(): void {
    this.problem = `Another Porta server took over ${this.dataFolder}. Restart this one to use its threads.`;
    console.error(`[threads] ${this.problem}`);
  }

  private async loadAll(): Promise<void> {
    for (const id of this.store.list()) {
      this.load(id);
      // Reading many threads must not block the rest of the server.
      await new Promise((resolve) => setImmediate(resolve));
      if (this.stopped) return;
    }
  }

  private load(id: string): void {
    try {
      const events = this.store.read(id);
      if (events.length === 0) return;
      const thread = newLiveThread(id);
      for (const event of events) thread.state.apply(event);
      thread.recent = events.slice(-RECENT_EVENTS);
      this.threads.set(id, thread);
      this.updateBindings(thread);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      console.error(`[threads] ${messageOf(err)}`);
      this.damaged.set(id, messageOf(err));
    }
  }

  /** After a restart, nothing that was waiting starts by itself. */
  private dropWaiting(thread: LiveThread): void {
    const { state } = thread;
    const discussion = discussionAfterRestart(state);
    if (discussion)
      this.commit(thread, { type: "discussion.saved", discussion });
    for (const run of state.unfinishedRuns()) {
      if (run.canSteer || run.steers?.some((s) => s.status === "sending"))
        this.commit(thread, { type: "run.saved", run: withoutLiveInput(run) });
      if (run.status !== "queued") continue;
      this.closeRun(thread, run, {
        status: "interrupted",
        text: "",
        error: {
          code: "server_stopped",
          message: `Porta stopped before it asked ${nameOf(state, run)}. Nothing was sent.`,
        },
      });
    }
  }

  // ── Reading ──

  /** Throws while another Porta server holds the data folder. */
  assertAvailable(): void {
    if (this.problem)
      throw new HubError(503, "threads_unavailable", this.problem);
  }

  /** Throws the reason when the thread cannot be read right now. */
  assertReadable(threadId: string): void {
    this.require(threadId);
  }

  list(): ThreadSummary[] {
    this.assertAvailable();
    const damaged = [...this.damaged].map(([id, reason]): ThreadSummary => ({
      id,
      title: "Unreadable thread",
      createdAt: "",
      updatedAt: "",
      participants: [],
      status: "idle",
      sessions: [],
      damaged: reason,
    }));
    return [...this.threads.values()]
      .map(({ state }) => state.summary())
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .concat(damaged);
  }

  /** Threads with this text in the name or a message, newest first. */
  search(text: string): ThreadSummary[] {
    const wanted = text.toLowerCase();
    return this.list().flatMap((summary) => {
      const state = this.threads.get(summary.id)?.state;
      const match = [...(state?.messages ?? [])]
        .reverse()
        .find((message) => message.text.toLowerCase().includes(wanted));
      if (match) return [{ ...summary, snippet: around(match.text, wanted) }];
      return hasInName(summary, wanted) ? [summary] : [];
    });
  }

  /** The thread that continues a native session. */
  threadFor(ref: SessionRef): string | undefined {
    return this.bindings.get(sessionKey(ref));
  }

  /** With the newest messages, at most `limit`, and none before `from`. */
  snapshot(threadId: string, limit: number, from = 0): ThreadSnapshot {
    const thread = this.require(threadId);
    const { state } = thread;
    const messages = state.messages
      .filter(({ seq }) => seq >= from)
      .slice(-limit);
    const latest = new Map<string, Run>();
    const unconfirmed: Run[] = [];
    const artifacts = [...state.artifacts.values()];
    for (const run of state.runs.values())
      if (run.taskId && state.tasks.has(run.taskId)) {
        latest.set(run.taskId, run);
        if (isLost(run)) unconfirmed.push(run);
      }
    return {
      thread: state.thread(),
      seq: state.seq,
      tasks: [...state.tasks.values()],
      artifacts,
      ...pageOf(state, messages, [
        ...state.unfinishedRuns(),
        ...unconfirmed,
        ...latest.values(),
        ...artifacts.map((a) => state.runs.get(a.runId)!),
      ]),
      hasMoreMessages: state.messages.length > messages.length,
      activity: [...thread.live.values()].flatMap((live) => [
        ...live.activity.values(),
      ]),
      drafts: [...thread.live].flatMap(([runId, { sentDraft }]) =>
        sentDraft ? [{ runId, text: sentDraft }] : [],
      ),
    };
  }

  messagesBefore(
    threadId: string,
    before: number,
    limit: number,
  ): MessagesPage {
    const { state } = this.require(threadId);
    const older = state.messages.filter((message) => message.seq < before);
    return {
      ...pageOf(state, older.slice(-limit)),
      hasMoreMessages: older.length > limit,
    };
  }

  activity(threadId: string, runId: string): RunActivity[] {
    const thread = this.require(threadId);
    if (!thread.state.runs.has(runId)) throw notFound("run");
    const live = thread.live.get(runId);
    return live
      ? [...live.activity.values()]
      : this.store.readActivity(threadId, runId);
  }

  /** A picture of one of the thread's messages. */
  image(threadId: string, imageId: string): { mimeType: string; data: Buffer } {
    this.require(threadId);
    const data = this.store.readImage(threadId, imageId);
    if (!data) throw notFound("picture");
    return { mimeType: mimeTypeOf(imageId), data };
  }

  /**
   * Sends everything after `after`, and from then on every change. Nothing can
   * happen in between, so no change is missed or sent twice.
   */
  subscribe(
    threadId: string,
    after: number,
    send: (frame: ThreadFrame) => void,
  ): () => void {
    const thread = this.require(threadId);
    const { state, recent } = thread;
    const oldest = recent[0]?.seq ?? 1;
    if (after > state.seq || after < oldest - 1) {
      send({ type: "reset" });
      return () => {};
    }
    send({ type: "ready", contractVersion: CONTRACT_VERSION, seq: state.seq });
    for (const event of recent)
      if (event.seq > after) send(eventFrame(state, event));
    for (const [runId, live] of thread.live) {
      for (const activity of live.activity.values())
        send({ type: "activity", activity });
      send({ type: "draft", runId, offset: 0, text: live.sentDraft });
    }
    thread.subscribers.add(send);
    return () => thread.subscribers.delete(send);
  }

  // ── Threads ──

  async create(request: CreateThreadRequest): Promise<CreateThreadResponse> {
    this.claimFolder();
    if (request.agents.length === 0)
      throw invalid("Choose at least one agent.");
    assertDistinct(request.agents);
    if (request.agents.filter((agent) => agent.driver).length > 1)
      throw invalid("Choose only one Driver.");
    if (request.message) checkMessage(request.message);
    const existing = this.existingThread(request);
    if (existing) return existing;

    // Opening an existing session imports its history. Starting a chat with
    // several agents invites them instead, with no earlier messages.
    const startingTogether = request.agents.length > 1 && !!request.message;
    const prepared = await Promise.all(
      request.agents.map(async (invite) => {
        const entry = await this.prepare(invite);
        return startingTogether ? entry : this.prepareImages(entry);
      }),
    );
    // The same request may have come in twice while the history was read.
    const meanwhile = this.existingThread(request);
    if (meanwhile) return meanwhile;
    for (const { invite } of prepared) this.assertUnbound(invite);

    const thread = newLiveThread(shortId("th"));
    const [first] = prepared;
    const participants: Participant[] = [
      {
        id: HUMAN_ID,
        kind: "human",
        name: "You",
        handle: HUMAN_HANDLE,
        joinedAt: now(),
      },
    ];
    for (const entry of prepared)
      participants.push(newParticipant(entry, participants, startingTogether));
    const cwd = participants[1].agent?.cwd;
    const project =
      request.project ?? (cwd ? { name: basename(cwd), path: cwd } : undefined);
    const title =
      request.title?.trim() ||
      (!startingTogether &&
        readableTitle(first.history?.session.title ?? "")) ||
      firstLine(request.message?.text ?? "") ||
      "New thread";

    try {
      this.commit(
        thread,
        {
          type: "thread.saved",
          thread: {
            id: thread.id,
            title,
            createdAt: now(),
            ...(project ? { project } : {}),
          },
        },
        ...participants.map((participant): ThreadEventBody => ({
          type: "participant.saved",
          participant,
        })),
        ...prepared.flatMap(({ history }, index) =>
          history && !startingTogether
            ? this.newMessages(thread, participants[index + 1], history.turns)
            : [],
        ),
      );
    } catch (err) {
      // Its pictures are saved first, and nobody would ever find them.
      this.attempt("clean up", () => this.store.delete(thread.id));
      throw err;
    }
    this.threads.set(thread.id, thread);
    this.updateBindings(thread);
    try {
      if (request.message) this.post(thread.id, request.message);
    } catch (err) {
      // The client will send all of it again, so nothing may stay behind.
      this.attempt("remove a thread", () => this.delete(thread.id));
      throw err;
    }
    return { thread: thread.state.summary(), created: true };
  }

  rename(threadId: string, title: string): void {
    const thread = this.require(threadId);
    const trimmed = title.trim().slice(0, 200);
    if (!trimmed) throw invalid("A thread needs a title.");
    this.commit(thread, {
      type: "thread.saved",
      thread: { ...thread.state.head!, title: trimmed },
    });
  }

  /** Deletes the shared thread. The agents keep their own sessions. */
  delete(threadId: string): void {
    const thread = this.require(threadId);
    this.store.delete(threadId);
    clearTimeout(thread.deadlineTimer);
    this.threads.delete(threadId);
    this.releaseBindings(thread);
    for (const run of thread.live.values()) abandon(run);
    thread.live.clear();
    this.broadcast(thread, { type: "deleted" });
    thread.subscribers.clear();
  }

  // ── Participants ──

  async invite(threadId: string, request: InviteRequest): Promise<Participant> {
    const thread = this.require(threadId);
    this.assertUnbound(request);
    const prepared = await this.prepare(request);
    this.assertCurrent(thread);
    this.assertUnbound(request);

    const { state } = thread;
    // With its old session, an agent is the one that has left. It still knows
    // what it has read there.
    const former = formerOwner(state, request);
    if (request.driver && driverOf(state.agents()))
      throw invalid("This thread already has a Driver.");
    const participant = newParticipant(
      prepared,
      [...state.participants.values()],
      true,
      former,
    );
    participant.joinedSeq = state.seq + 1;
    const messageIds = selectMessages(state, request.share);
    // What it never got to read before is up to the human once more, unless
    // they had asked it that.
    const unshared = (former ? state.unreadBy(former.id) : []).filter(
      ({ id, authorId, to }) =>
        !messageIds.includes(id) &&
        !(authorId === HUMAN_ID && to.includes(participant.id)),
    );
    this.commit(
      thread,
      { type: "participant.saved", participant },
      ...(request.driver ? assignDriver(state, participant.id) : []),
      ...unshared.map((message): ThreadEventBody => ({
        type: "message.saved",
        message: {
          ...message,
          audience: message.audience.filter((id) => id !== participant.id),
        },
      })),
      ...sharing(participant.id, messageIds),
    );
    this.updateBindings(thread);
    if (former) this.lookUpLostRunsOf(thread, participant);
    this.advance(thread); // It may have something to say about them.
    return participant;
  }

  updateParticipant(
    threadId: string,
    participantId: string,
    request: UpdateParticipantRequest,
  ): Participant {
    const thread = this.require(threadId);
    const participant = requireAgent(thread, participantId);
    const { model, effort, fullAccessInDiscussion, driver, ...agent } =
      participant.agent!;
    const adapter = this.agents.find(agent);
    if (adapter) checkAccess(adapter, request.access);
    const { state } = thread;
    const previous = driverOf(state.agents());
    const isDriver = request.driver ?? !!driver;
    const changing = isDriver !== !!driver;
    const changes = changing
      ? assignDriver(state, isDriver ? participantId : undefined)
      : [];
    const access = request.access ?? agent.access;
    const reviewer = !isDriver && previous && previous.id !== participantId;
    const canDelegate = access === "full" && !reviewer;
    if (
      request.fullAccessInDiscussion &&
      (!canDelegate ||
        !adapter?.capabilities.accessLevels.some(
          ({ level }) => level === "full",
        ))
    )
      throw invalid(
        "Only an agent with Full access that is not a Reviewer can use it in discussions.",
      );
    const delegate =
      canDelegate && (request.fullAccessInDiscussion ?? fullAccessInDiscussion);
    const nextModel = request.model === undefined ? model : request.model;
    const nextEffort =
      request.effort === undefined && nextModel === model
        ? effort
        : request.effort;
    const updated: Participant = {
      ...participant,
      agent: {
        ...agent,
        access,
        ...(isDriver ? { driver: true } : {}),
        ...(delegate ? { fullAccessInDiscussion: true } : {}),
        ...(nextModel ? { model: nextModel } : {}),
        ...(nextEffort ? { effort: nextEffort } : {}),
      },
    };
    // A correction cannot change the policy of an existing native turn.
    // Once permissions change, new requests must start under the new policy.
    if (agent.access !== access || !!fullAccessInDiscussion !== !!delegate) {
      for (const run of state.runsOf(participantId)) {
        if (!run.startedAt || !isUnfinished(run)) continue;
        changes.push({ type: "run.saved", run: { ...run, canSteer: false } });
      }
    }
    this.commit(thread, ...changes, {
      type: "participant.saved",
      participant: updated,
    });
    if (changing) this.advance(thread);
    return updated;
  }

  /** The agent leaves with its session. What it wrote stays. */
  async removeParticipant(
    threadId: string,
    participantId: string,
  ): Promise<void> {
    const thread = this.require(threadId);
    const participant = requireAgent(thread, participantId);
    const discussion = discussionWithout(thread.state, participantId);
    // It leaves first, so nothing that happens from now on can reach it.
    this.commit(
      thread,
      {
        type: "participant.saved",
        participant: { ...participant, leftAt: now() },
      },
      ...(discussion
        ? [{ type: "discussion.saved" as const, discussion }]
        : []),
    );
    this.updateBindings(thread);
    // With the discussion, the answers end that others still wait to give.
    const isOver = (run: Run) =>
      run.participantId === participantId ||
      (discussion?.status === "ended" &&
        run.automatic &&
        run.status === "queued");
    // The last one first. Else the end of one would start the next.
    const open = thread.state.unfinishedRuns().filter(isOver);
    await Promise.all(
      open.reverse().map(({ id }) =>
        this.stopRun(thread, id).catch((err) =>
          // The thread shows whether the agent has stopped.
          console.warn(`[threads] could not stop a run: ${messageOf(err)}`),
        ),
      ),
    );
    this.advance(thread);
  }

  share(threadId: string, participantId: string, messageIds: string[]): void {
    const thread = this.require(threadId);
    requireAgent(thread, participantId);
    const selected = selectMessages(thread.state, {
      mode: "selected",
      messageIds,
    });
    if (selected.length === 0) throw invalid("Choose at least one message.");
    this.commit(thread, ...sharing(participantId, selected));
    this.advance(thread);
  }

  // ── Messages and turns ──

  task(threadId: string, request: TaskRequest): WorkTask | undefined {
    const thread = this.require(threadId);
    if (request.action === "create" && request.clientTaskId) {
      const id = thread.state.createdTasks.get(request.clientTaskId);
      if (id) return thread.state.tasks.get(id);
    }
    const change = taskChange(thread.state, request);
    const changes: ThreadEventBody[] = [change];
    if (change.type === "task.removed") {
      const pins = [...thread.state.artifacts.values()];
      for (const artifact of pins) {
        if (artifact.taskId !== change.id) continue;
        const saved = pins.some(
          (pin) => !pin.taskId && sameSource(artifact, pin),
        );
        changes.push(
          saved
            ? { type: "artifact.removed", id: artifact.id }
            : {
                type: "artifact.saved",
                artifact: { ...artifact, taskId: undefined },
              },
        );
      }
    }
    this.commit(thread, ...changes);
    return change.type === "task.saved" ? change.task : undefined;
  }

  private result(
    thread: LiveThread,
    { runId, itemId, agentIndex, childId }: ArtifactSource,
  ) {
    const run = thread.state.runs.get(runId);
    if (!run || run.bid) throw notFound("run");
    if (itemId !== undefined) {
      const entry = this.activity(thread.id, runId).find(
        (item) => item.id === itemId,
      );
      const index =
        childId === undefined
          ? agentIndex
          : entry?.item.kind === "subagent" && childId
            ? entry.item.agents.findIndex((a) => a.id === childId)
            : -1;
      const result = entry && activityResult(entry.item, index);
      if (result) return result;
    } else if (
      agentIndex === undefined &&
      childId === undefined &&
      run.replyId
    ) {
      const reply = thread.state.message(run.replyId);
      if (reply?.text && !reply.progress && reply.status === "complete")
        return {
          kind: "answer" as const,
          text: reply.text,
          childId: undefined,
        };
    }
    throw notFound("result");
  }

  pinArtifact(threadId: string, request: PinArtifactRequest): Artifact {
    const thread = this.require(threadId);
    const { artifacts, tasks } = thread.state;
    const { newTask, taskId, runId, itemId, agentIndex } = request;
    if (newTask !== undefined && taskId) throw invalid("Choose one task.");
    if (request.taskId && !tasks.has(request.taskId)) throw notFound("task");
    const { kind, text, childId } = this.result(thread, request);
    // Children may arrive in a different order on a later update. Prefer
    // a stable provider ID even when the selection was made by position.
    const source = {
      runId,
      itemId,
      ...(childId ? { childId } : { agentIndex }),
    };
    for (const pin of artifacts.values()) {
      if (!sameSource(pin, source)) continue;
      if (
        newTask !== undefined
          ? tasks.get(pin.taskId ?? "")?.title === newTask.trim()
          : pin.taskId === taskId
      )
        return pin;
    }
    const change =
      newTask === undefined
        ? undefined
        : taskChange(thread.state, {
            action: "create",
            fields: { title: newTask, paths: [], dependsOn: [] },
          });
    const artifact: Artifact = {
      ...source,
      taskId: change?.type === "task.saved" ? change.task.id : taskId,
      participantId: thread.state.runs.get(request.runId)!.participantId,
      id: shortId("art"),
      kind,
      title: text.trim().split("\n", 1)[0].slice(0, 120),
    };
    this.commit(thread, ...(change ? [change] : []), {
      type: "artifact.saved",
      artifact,
    });
    return artifact;
  }

  artifact(threadId: string, id: string): string {
    const thread = this.require(threadId);
    const pin = thread.state.artifacts.get(id);
    if (!pin) throw notFound("artifact");
    return this.result(thread, pin).text;
  }

  unpinArtifact(threadId: string, id: string): void {
    const thread = this.require(threadId);
    if (thread.state.artifacts.has(id))
      this.commit(thread, { type: "artifact.removed", id });
  }

  startTask(threadId: string, request: StartTaskRequest): Message {
    const { text, participantId, clientMessageId } = request;
    return this.postRequest(
      threadId,
      { text, clientMessageId, to: [participantId] },
      request,
    );
  }

  post(threadId: string, request: PostMessageRequest): Message {
    return this.postRequest(threadId, request);
  }

  private postRequest(
    threadId: string,
    request: PostMessageRequest,
    start?: StartTaskRequest,
  ): Message {
    const thread = this.require(threadId);
    const { state } = thread;
    const known = state.messageFor(request.clientMessageId);
    if (known) return known;

    const images = checkMessage(request);
    if (request.replyTo && !state.message(request.replyTo.messageId)) {
      throw notFound("message you reply to");
    }
    const to = recipientsOf(state, request);
    if (request.volunteers && request.to && to.length < 2)
      throw invalid("Choose a group for Volunteers.");
    // As with Everyone, explicit mentions on the first post take precedence.
    const voluntary =
      request.volunteers &&
      to.length > 1 &&
      (request.to || !findMentions(request.text, state.agents()).length);
    const task = start && claimTask(state, start);
    const linked =
      task?.id ??
      (request.replyTo && state.message(request.replyTo.messageId)?.taskId);
    this.checkDeadline(thread);
    const canAnybodyAnswer =
      state.discussion?.open && state.discussion.status === "active";
    const message: Message = {
      id: shortId("m"),
      seq: 0,
      authorId: HUMAN_ID,
      text: request.text.trim() ? request.text : "",
      ...(images.length > 0 ? { images: this.saveImages(thread, images) } : {}),
      createdAt: now(),
      to,
      ...(to.length === 0 && canAnybodyAnswer ? { toAnybody: true } : {}),
      ...(voluntary ? { volunteers: true } : {}),
      audience: state.agents().map((agent) => agent.id),
      ...(request.replyTo ? { replyTo: request.replyTo } : {}),
      ...(linked ? { taskId: linked } : {}),
      clientMessageId: request.clientMessageId,
      status: "complete",
    };
    // An open discussion counts from here. What the agents at work have used
    // until now must not count again when their turns end.
    if (state.discussion?.open && !state.discussion.endsAt) {
      for (const [runId, live] of thread.live)
        this.saveUsage(thread, runId, live);
    }
    const { followUp } = request;
    // Whoever may inform active workers without assigning them a reply.
    const targets = followUp
      ? followUpTargets(
          state.unfinishedRuns(),
          state.messages,
          message.toAnybody ? message.audience : message.to,
          linked,
          message.toAnybody,
          driverOf(state.agents())?.id,
        ).filter(({ run }) => followUp.runIds.includes(run.id))
      : [];
    const readers = message.volunteers
      ? []
      : message.toAnybody
        ? targets.map((t) => t.run.participantId)
        : message.to;
    if (
      !linked &&
      targets[0]?.scope &&
      targets.every((t) => t.scope === targets[0].scope)
    )
      message.taskId = targets[0].scope;
    const pending: { runId: string; update: Steer }[] = [];
    const interrupt: Run[] = [];
    const round = voters(state, message, request);
    // Everyone reserves an answer even for a missing vote. Volunteers
    // reserve theirs only when their positive vote is saved.
    const runs: Run[] = [...round].map((id) => ({
      ...newRun(id, message.id),
      roundId: message.id,
      bid: {},
      optional: true,
    }));
    for (const participantId of readers) {
      if (task && start) {
        runs.push({
          ...newRun(participantId, message.id),
          taskId: task.id,
          taskRevision: task.revision,
          role: start.role,
        });
        continue;
      }
      const target = targets.find(
        ({ run }) => run.participantId === participantId,
      );
      const active = target?.run;
      const live = active && thread.live.get(active.id);
      if (active && live && !live.result && !live.cancelRequested) {
        if (
          followUp?.mode === "steer" &&
          target.canSteer &&
          live.handle?.steer
        ) {
          const update: Steer = {
            messageId: message.id,
            promptId: randomUUID(),
            status: "sending",
          };
          pending.push({ runId: active.id, update });
          runs.push({ ...active, steers: [...(active.steers ?? []), update] });
          continue;
        }
        if (!message.toAnybody && followUp?.mode === "interrupt") {
          interrupt.push(active);
          runs.push(
            ...this.runsForQuestion(
              thread,
              participantId,
              message,
              active.id,
              active,
            ),
          );
          continue;
        }
      }
      if (message.toAnybody) continue;
      if (round.has(participantId))
        runs.push({
          ...newRun(participantId, message.id),
          roundId: message.id,
        });
      else
        runs.push(
          ...this.runsForQuestion(
            thread,
            participantId,
            message,
            undefined,
            active,
          ),
        );
    }
    if (message.toAnybody && pending.length)
      message.liveFor = pending.map(({ runId }) => runId);
    const discussion = discussionAfterQuestion(
      state,
      runs.some(
        ({ id, automatic }) => !automatic && state.runs.get(id)?.automatic,
      ),
    );
    this.commit(
      thread,
      { type: "message.saved", message },
      ...(task ? [{ type: "task.saved" as const, task }] : []),
      ...runs.map((run): ThreadEventBody => ({ type: "run.saved", run })),
      ...(discussion
        ? [{ type: "discussion.saved" as const, discussion }]
        : []),
    );
    for (const { runId, update } of pending) this.steer(thread, runId, update);
    for (const run of interrupt)
      void this.stopRun(thread, run.id).catch((err) =>
        console.warn(`[threads] could not interrupt: ${messageOf(err)}`),
      );
    this.advance(thread);
    return state.message(message.id)!;
  }

  /**
   * The adapter only handles native input. Never try another delivery path
   * after losing a receipt: it may already be doing the work.
   */
  private async sendUpdate(
    thread: LiveThread,
    live: LiveRun,
    run: Run,
    message: Message,
    promptId: string,
  ): Promise<boolean | undefined> {
    if (
      live.cancelRequested ||
      live.result ||
      !run.canSteer ||
      !live.handle?.steer ||
      !run.nativeTurnId
    )
      return false;
    const { state } = thread;
    const participant = state.participants.get(run.participantId)!;
    if (participant.leftAt) return false;
    const work = workContext(
      sharedWork(thread, run, undefined, handoffScope(state, run)),
    );
    const { context, text, images } = buildPrompt({
      state,
      participant,
      messages: [message],
      triggerId: message.id,
      steering: true,
      taskId: run.taskId,
      work,
      previousWork: live.lastWork,
      role: run.role,
      access: run.access,
    });
    const attachments = this.loadImages(thread, images);
    if (attachments.length !== images.length) return false;
    // In a shared thread the user's words and attribution are in context.
    // Only a direct correction carries the request to answer rather than pass.
    const prompt = message.toAnybody && context ? "" : text;
    const input = {
      nativeTurnId: run.nativeTurnId,
      promptId,
      context,
      prompt,
      images: attachments,
    };
    // Save the exact input before dispatch: even a lost receipt can leave
    // a native follow-up that must not be imported as another conversation.
    const inputKey = keyOfUpdate(input);
    const steers = run.steers?.map((s) =>
      s.promptId === promptId ? { ...s, inputKey } : s,
    );
    this.commit(thread, { type: "run.saved", run: { ...run, steers } });
    try {
      const received = await withTimeout(
        live.handle.steer(input),
        this.timing.readMs,
        participant.name,
      );
      if (received) {
        live.lastWork = work;
        live.promptChars +=
          prompt.length +
          (context?.length ?? 0) +
          images.length * CHARS_PER_IMAGE;
      }
      return received;
    } catch {
      live.lastWork = undefined;
      return undefined;
    }
  }

  private steer(thread: LiveThread, runId: string, update: Steer): void {
    const live = thread.live.get(runId)!;
    const work = (live.steering ?? Promise.resolve())
      .then(async () => {
        if (thread.live.get(runId) !== live) return;
        const { state } = thread;
        const current = state.runs.get(runId)!;
        const message = state.message(update.messageId)!;
        const { participantId } = current;
        const received = await this.sendUpdate(
          thread,
          live,
          current,
          message,
          update.promptId,
        );
        if (thread.live.get(runId) !== live) return;
        const latest = state.runs.get(runId)!;
        // The turn can pick it up before the RPC replies, even if that reply
        // is lost. Never demote a confirmed input or queue a second copy.
        if (
          latest.steers?.some(
            (s) => s.promptId === update.promptId && s.started,
          )
        )
          return;
        // A plain Stop must not start work. A Stop and continue, however,
        // must include even a preceding correction that never left Porta.
        const continuing = state
          .runsOf(participantId)
          .some((r) => r.status === "queued" && r.continueAfter === runId);
        if (
          received === false &&
          (state.participants.get(participantId)?.leftAt ||
            (live.cancelRequested && !continuing))
        )
          return;
        const changes: ThreadEventBody[] = [
          { type: "run.saved", run: settleSteer(latest, update, received) },
        ];
        if (received === false && !message.toAnybody) {
          const queued = this.runsForQuestion(
            thread,
            participantId,
            message,
            continuing ? runId : undefined,
            latest,
          );
          for (const run of queued) changes.push({ type: "run.saved", run });
        }
        this.commit(thread, ...changes);
      })
      .catch((err) => {
        console.warn(`[threads] could not save a follow-up: ${messageOf(err)}`);
      });
    live.steering = work;
    void work.then(() => {
      if (live.steering === work) live.steering = undefined;
    });
  }

  private saveImages(
    thread: LiveThread,
    images: CheckedImage[],
  ): MessageImage[] {
    return saved(() =>
      images.map(({ extension, data }) => {
        const id = this.store.saveImage(thread.id, data, extension);
        return { id, mimeType: mimeTypeOf(id), bytes: data.length };
      }),
    );
  }

  /** A run that has ended already stays as it is. */
  async cancelRun(threadId: string, runId: string): Promise<void> {
    const thread = this.require(threadId);
    const run = thread.state.runs.get(runId);
    if (!run) throw notFound("run");

    // Stopping a reply in an open discussion only skips that turn.
    // Pause and Stop in the discussion bar still apply to the whole group.
    const { discussion } = thread.state;
    if (
      discussion?.status === "active" &&
      !discussion.open &&
      stopConcerns(discussion, run)
    ) {
      // A full disk must not keep the human from stopping an agent.
      this.attempt("pause a discussion", () =>
        this.commit(thread, {
          type: "discussion.saved",
          discussion: {
            ...discussion,
            status: "paused",
            note: "You stopped a turn.",
          },
        }),
      );
    }
    // Stop can cross a positive vote in flight. Even a finished ballot
    // may now have a queued or speaking partner. Stop the answer first.
    const pair = run.roundId
      ? thread.state
          .runsOf(run.participantId)
          .find(
            (r) =>
              r.roundId === run.roundId &&
              !r.retryOf &&
              !!r.bid !== !!run.bid &&
              isUnfinished(r),
          )
      : undefined;
    const stopping = pair ? (run.bid ? [pair, run] : [run, pair]) : [run];
    for (const { id } of stopping) {
      if (
        isUnfinished(thread.state.runs.get(id)!) &&
        !thread.live.get(id)?.cancelRequested
      )
        await this.stopRun(thread, id);
    }
  }

  private async stopRun(thread: LiveThread, runId: string): Promise<void> {
    const live = thread.live.get(runId);
    if (!live) {
      const run = thread.state.runs.get(runId)!;
      this.closeRun(thread, run, { status: "canceled", text: "" });
      this.advance(thread);
      return;
    }
    live.cancelRequested = true;
    try {
      await this.stopAgent(thread, runId, live);
    } catch (err) {
      throw fromAdapter(err);
    }
  }

  private async stopAgent(
    thread: LiveThread,
    runId: string,
    live: LiveRun,
  ): Promise<void> {
    if (live.waitTimer) {
      this.finish(thread, runId, { status: "canceled", text: "" });
      return;
    }
    // Not sent yet, then `begin` looks at the flag. Or it has just ended.
    if (!live.handle || live.result) return;
    const run = thread.state.runs.get(runId)!;
    if (!run.stopRequestedAt) {
      // The agent can be out of reach for longer than this process lives.
      this.attempt("save that an agent has to stop", () =>
        this.commit(thread, {
          type: "run.saved",
          run: { ...run, stopRequestedAt: now() },
        }),
      );
    }
    live.cancelTimer ??= setTimeout(() => {
      const error = stopUnconfirmed(nameOf(thread.state, run));
      const guess = { status: "interrupted", text: live.draft, error } as const;
      this.finish(thread, runId, guess, true);
    }, this.timing.cancelMs);
    await live.handle.cancel();
  }

  /** Asks again. Only ever because the human wants to. */
  retryRun(threadId: string, runId: string): Run {
    const thread = this.require(threadId);
    const { state } = thread;
    const run = state.runs.get(runId);
    if (!run) throw notFound("run");
    // The client did not hear that it has asked already, or another one has.
    const known = [...state.runs.values()].find((r) => r.retryOf === runId);
    if (known) return known;
    if ([...state.runs.values()].some((r) => r.takeoverOf === runId))
      throw conflict(
        "not_retryable",
        "Another agent has taken over this work.",
      );
    if (run.taskId && run.goalMessageId)
      throw conflict("not_retryable", "Resume the goal to retry this task.");
    if (
      isUnfinished(run) ||
      run.status === "completed" ||
      (run.roundId && run.bid)
    ) {
      throw conflict(
        "not_retryable",
        "Only a run that did not finish can be repeated.",
      );
    }
    const participant = requireAgent(thread, run.participantId);
    if (state.runsOf(participant.id).some(isUnfinished)) {
      throw conflict("agent_busy", `${participant.name} is already working.`);
    }
    const task =
      run.taskId && run.role
        ? claimTask(state, {
            id: run.taskId,
            revision: run.taskRevision,
            role: run.role,
            participantId: participant.id,
          })
        : undefined;
    const retry: Run = {
      ...newRun(run.participantId, run.triggerId),
      ...(task
        ? { taskId: task.id, taskRevision: task.revision, role: run.role }
        : {}),
      ...(run.optional ? { optional: true } : {}),
      ...(run.optional && run.roundId ? { roundId: run.roundId } : {}),
      messageIds: run.messageIds,
      retryOf: run.id,
    };
    this.commit(
      thread,
      ...(task ? [{ type: "task.saved" as const, task }] : []),
      { type: "run.saved", run: retry },
    );
    this.advance(thread);
    return retry;
  }

  /**
   * The only way to answer an approval. It takes the human's choice from the
   * API, so nothing that is written in a thread can approve an action.
   */
  async respond(
    threadId: string,
    approvalId: string,
    response: ApprovalResponse,
  ): Promise<void> {
    const thread = this.require(threadId);
    const approval = thread.state.approvals.get(approvalId);
    if (!approval) throw notFound("request");
    const live = thread.live.get(approval.runId);
    if (approval.status !== "pending" || !live?.handle) {
      throw conflict("approval_closed", "This request is no longer open.");
    }
    const answered = resolved(approval, response);

    // Saved first. The thread must never miss what a person allowed, and a
    // second answer from another device must not get through.
    this.saveApproval(thread, answered);
    try {
      await live.handle.respond(approval.request.id, response);
    } catch (err) {
      // Open again, so the human can repeat an answer that was lost. If it did
      // arrive, the agent closes the request and says so.
      const isLive = thread.live.get(approval.runId) === live;
      if (isLive && !live.closed.has(approval.request.id)) {
        const { code } = toRunError(err);
        if (code === "connection_lost" || code === "agent_unavailable") {
          const earlier = live.unconfirmed.get(approval.id) ?? [];
          live.unconfirmed.set(approval.id, [...earlier, answered]);
        }
        this.saveApproval(thread, approval);
      }
      throw fromAdapter(err);
    }
  }

  discuss(threadId: string, request: DiscussionRequest): void {
    const thread = this.require(threadId);
    this.checkDeadline(thread);
    const discussion = changeDiscussion(thread.state, request);
    const events: ThreadEventBody[] = [];
    // The goal is a real human message, persisted atomically with its first
    // handoff. It is not a synthetic instruction sent on behalf of an agent.
    const goalState = discussion.goalState;
    if (
      discussion.goal &&
      goalState?.messageId &&
      goalState.messageId !== thread.state.discussion?.goalState?.messageId
    ) {
      events.push({
        type: "message.saved",
        message: {
          id: goalState.messageId,
          seq: 0,
          authorId: HUMAN_ID,
          text: discussion.goal,
          createdAt: now(),
          ...(discussion.open
            ? { to: [], toAnybody: true }
            : { to: [goalState.team[0]] }),
          audience: goalState.team,
          status: "complete",
        },
      });
    }
    // Retire unsent reservations atomically with the hold. A regular Stop
    // would consume the winner's bid and could race an immediate resume.
    const shelved =
      request.action === "newMessages"
        ? thread.state
            .unfinishedRuns()
            .filter(
              (run) =>
                run.automatic &&
                run.status === "queued" &&
                run.discussionId === discussion.id,
            )
        : [];
    for (const run of shelved) {
      events.push({
        type: "run.saved",
        run: {
          ...run,
          status: "canceled",
          shelved: true,
          messageIds: [],
          finishedAt: now(),
        },
      });
    }
    this.commit(thread, ...events, { type: "discussion.saved", discussion });
    for (const { id } of shelved) {
      const live = thread.live.get(id);
      if (live) clearTimers(live);
      thread.live.delete(id);
    }
    if (request.action === "stop") {
      for (const run of thread.state.unfinishedRuns()) {
        if (!run.automatic) continue;
        this.stopRun(thread, run.id).catch((err) =>
          console.warn(`[threads] could not stop a run: ${messageOf(err)}`),
        );
      }
    }
    this.advance(thread);
  }

  /** Looks for turns that were made in the agents' own clients. Never rejects. */
  async refresh(threadId: string): Promise<void> {
    const thread = this.threads.get(threadId);
    if (!thread || this.problem) return;
    const due = thread.state.agents().filter(({ id }) => {
      const checkedAt = thread.checkedAt.get(id) ?? -Infinity;
      return (
        performance.now() - checkedAt >= this.timing.refreshMs &&
        !thread.state.runsOf(id).some(isUnfinished)
      );
    });
    await Promise.all(due.map(({ id }) => this.importNews(thread, id)));
  }

  // ── Scheduling ──

  private watchDeadline(thread: LiveThread): void {
    clearTimeout(thread.deadlineTimer);
    const discussion = thread.state.discussion;
    if (!discussion?.endsAt || discussion.status === "ended") return;
    const remaining = Date.parse(discussion.endsAt) - Date.now();
    thread.deadlineTimer = setTimeout(
      () => {
        // Timers use elapsed time. The wall clock may have moved back.
        if (!expiredDiscussion(thread.state.discussion))
          this.watchDeadline(thread);
        else this.advance(thread);
      },
      Math.max(0, remaining),
    );
    thread.deadlineTimer.unref();
  }

  private checkDeadline(thread: LiveThread): void {
    const discussion = expiredDiscussion(thread.state.discussion);
    if (discussion)
      this.commit(thread, { type: "discussion.saved", discussion });
  }

  /** Starts everything that may start now. Never throws. */
  private advance(thread: LiveThread, ready?: ReadonlySet<string>): void {
    const isCurrent = this.threads.get(thread.id) === thread;
    if (this.stopped || this.problem || !isCurrent) return;
    if (this.attempt("start a turn", () => this.startTurns(thread, ready)))
      this.reportRest(thread);
    else this.advanceLater(thread);
  }

  /** For turns that could not be saved, most likely because the disk is full. */
  private advanceLater(thread: LiveThread): void {
    thread.retryTimer ??= setTimeout(() => {
      thread.retryTimer = undefined;
      this.advance(thread);
    }, this.timing.retryMs);
    thread.retryTimer.unref();
  }

  private startTurns(thread: LiveThread, ready?: ReadonlySet<string>): void {
    const { state } = thread;
    this.checkDeadline(thread);
    const pending = state.unfinishedRuns();
    const waiting = waitingForFloor(state, pending, (run) => {
      const live = thread.live.get(run.id);
      return !live ? "waiting" : live.released ? "released" : "speaking";
    });
    const held = new Set<string>();
    for (const run of pending) {
      if (run.status !== "queued" || thread.live.has(run.id)) continue;
      if (waiting.has(run.id)) {
        // An optional speaking slot must not block a new direct request.
        if (!run.optional) held.add(run.participantId);
        continue;
      }
      if (held.has(run.participantId) || this.isBehind(thread, run)) continue;
      if (run.continueAfter) {
        const previous = state.runs.get(run.continueAfter);
        if (previous && isUnfinished(previous)) continue;
        if (
          previous?.status !== "canceled" &&
          previous?.status !== "completed"
        ) {
          this.closeRun(thread, run, {
            status: "failed",
            text: "",
            error: {
              code: "unfinished",
              message:
                "The previous turn may still be working. Check it before asking again. The correction was not sent.",
            },
          });
          continue;
        }
      }
      const live = newLiveRun();
      thread.live.set(run.id, live);
      this.watchFloor(thread, run, live);
      this.tryToBegin(thread, run.id, live);
    }

    // A queued correction follows its own worker, not every other speaker.
    if (state.discussion?.status !== "active") return;
    const open = state.unfinishedRuns();
    // For goals nextTurn admits only addressed conversation beside work;
    // the floor of a background worker does not block that conversation.
    if (
      (!state.discussion.goalState || state.discussion.restart?.goal) &&
      open.some(
        (r) =>
          thread.live.get(r.id)?.released === false &&
          (r.startedSeq ?? Infinity) >
            (state.discussion?.restart?.through ?? 0),
      )
    )
      return;
    if (thread.checkingReplacements) return;
    const candidates = new Set<Participant>();
    const next = nextTurn(state, open, (p) => {
      if (ready) return ready.has(p.id);
      candidates.add(p);
      return true;
    });
    if (!next) return;
    if (next.takeoverOf && !ready) {
      // A configured adapter may be offline. Check availability without
      // inference, then select again against the latest state, before claiming.
      thread.checkingReplacements = true;
      const discussionId = state.discussion.id;
      const available = new Set<string>();
      void Promise.all(
        [...candidates].map(async (p) => {
          try {
            const adapter = this.agents.find(p.agent!);
            if (
              !adapter ||
              (!p.agent!.nativeSessionId && !adapter.capabilities.newSessions)
            )
              return;
            const status = await withTimeout(adapter.status(), LOOK_UP_MS);
            if (status.state === "ready") available.add(p.id);
          } catch {
            /* Unable to confirm availability. */
          }
        }),
      ).then(() => {
        thread.checkingReplacements = false;
        this.advance(
          thread,
          state.discussion?.id === discussionId ? available : undefined,
        );
      });
      return;
    }
    const { turns, optional, bid, goalStep, discussion, assignment } = next;
    const duringGoal =
      next.duringGoal ??
      (discussion.restart?.goal ? discussion.goalState?.messageId : undefined);
    this.commit(
      thread,
      ...(discussion !== state.discussion
        ? [{ type: "discussion.saved" as const, discussion }]
        : []),
      ...(assignment
        ? [{ type: "task.saved" as const, task: assignment.task }]
        : []),
      ...turns.map(({ participantId, messageId }): ThreadEventBody => ({
        type: "run.saved",
        run: {
          ...newRun(participantId, messageId),
          automatic: true,
          discussionId: discussion.id,
          ...(duringGoal
            ? { duringGoal }
            : discussion.goalState?.messageId
              ? { goalMessageId: discussion.goalState.messageId }
              : {}),
          ...(goalStep ? { goalStep } : {}),
          ...(next.takeoverOf ? { takeoverOf: next.takeoverOf } : {}),
          ...(assignment
            ? {
                taskId: assignment.task.id,
                taskRevision: assignment.task.revision,
                role: assignment.role,
              }
            : {}),
          ...(optional ? { optional } : {}),
          ...(bid ? { bid: {} } : {}),
        },
      })),
    );
    this.startTurns(thread);
  }

  /** Only the floor expires. Never interrupt a real answer or its tools. */
  private watchFloor(thread: LiveThread, run: Run, live: LiveRun): void {
    if (run.bid && !run.roundId) return;
    // Optional group answers hold the floor until the final reply or pass.
    if (volunteerRound(run)) return;
    const voluntary =
      run.roundId && thread.state.message(run.roundId)?.volunteers;
    live.floorTimer = setTimeout(
      () => {
        if (thread.live.get(run.id) !== live || this.stopped || live.result)
          return;
        this.releaseFloor(thread, live);
        if (run.bid)
          void this.stopRun(thread, run.id).catch((err) =>
            console.warn(`[threads] could not stop a vote: ${messageOf(err)}`),
          );
      },
      !run.bid
        ? this.timing.floorMs
        : voluntary
          ? this.timing.volunteerBidMs
          : this.timing.bidMs,
    );
    live.floorTimer.unref();
  }

  private releaseFloor(thread: LiveThread, live: LiveRun): void {
    if (!live.floorTimer || live.released) return;
    clearTimeout(live.floorTimer);
    live.released = true;
    this.advance(thread);
  }

  /** Whether Porta still follows another run of the same agent. */
  private isBehind(thread: LiveThread, { id, participantId }: Run): boolean {
    return thread.state
      .runsOf(participantId)
      .some((other) => other.id !== id && thread.live.has(other.id));
  }

  /** Tells how it went once nobody works any more, and nobody is next. */
  private reportRest(thread: LiveThread): void {
    const { state, justEnded } = thread;
    if (
      thread.checkingReplacements ||
      justEnded.size === 0 ||
      state.unfinishedRuns().length > 0
    )
      return;
    const run = lastEnded(state.messages, [...state.runs.values()]);
    const isNews = run !== undefined && justEnded.has(run.id);
    justEnded.clear();
    // The human knows about the turns that they stopped.
    if (!isNews || run.status === "canceled") return;
    const reply = state.message(run.replyId ?? "");
    this.tell({ type: "finished", thread: state.thread(), run, reply });
  }

  /** Queue changes to commit together with a new question or a live refusal. */
  private runsForQuestion(
    thread: LiveThread,
    participantId: string,
    message: Message,
    continueAfter?: string,
    source?: Run,
  ): Run[] {
    const { state } = thread;
    const queue = state
      .runsOf(participantId)
      .filter(
        (run) =>
          run.status === "queued" &&
          !(run.optional && run.roundId) &&
          !(run.automatic && (run.goalMessageId || state.discussion?.goal)) &&
          !run.retryOf &&
          !thread.live.get(run.id)?.cancelRequested,
      );
    const questions = (messageIds: string[], slot?: Run): Run => {
      const triggerId = messageIds.at(-1)!;
      const {
        optional: _optional,
        bid: _bid,
        discussionId: _discussionId,
        ...run
      } = slot ?? newRun(participantId, triggerId);
      return {
        ...run,
        triggerId,
        messageIds,
        automatic: false,
        ...(source?.taskId
          ? {
              taskId: source.taskId,
              taskRevision: source.taskRevision,
              role: source.role,
            }
          : {}),
        ...(continueAfter ? { continueAfter } : {}),
      };
    };

    // A new post (seq 0) belongs at the tail. A refused update already has
    // a sequence and must precede requests queued while we waited for it.
    const index = message.seq
      ? queue.findIndex((r) => state.message(r.triggerId)!.seq > message.seq)
      : -1;
    const slot = queue.at(index); // -1 selects the last batch.
    if (!slot) return [questions([message.id])];
    const batch = slot.messageIds.map((id) => state.message(id)!);
    const cut =
      index < 0 ? batch.length : batch.findIndex((m) => m.seq > message.seq);
    const before = slot.messageIds.slice(0, cut);
    const after = slot.messageIds.slice(cut);
    if (
      slot.taskId === source?.taskId &&
      state.message(slot.triggerId)?.taskId === message.taskId &&
      canBatch(batch, message)
    )
      return [questions([...before, message.id, ...after], slot)];
    const next = questions([message.id]);
    if (index < 0 || !before.length) return [next];

    // A late refusal landed inside an existing batch. Split only that
    // batch. Never reuse another task's ID or role for the correction.
    return [
      { ...slot, triggerId: before.at(-1)!, messageIds: before },
      next,
      {
        ...slot,
        id: newRunId(),
        messageIds: after,
      },
    ];
  }

  private tryToBegin(thread: LiveThread, runId: string, live: LiveRun): void {
    this.begin(thread, runId, live).catch((err) => {
      console.error(`[threads] could not start a run: ${messageOf(err)}`);
      if (thread.live.get(runId) === live)
        this.beginLater(thread, runId, live, this.timing.retryMs);
    });
  }

  private beginLater(
    thread: LiveThread,
    runId: string,
    live: LiveRun,
    delayMs: number,
  ): void {
    clearTimeout(live.waitTimer);
    live.waitTimer = setTimeout(() => {
      live.waitTimer = undefined;
      this.tryToBegin(thread, runId, live);
    }, delayMs);
    live.waitTimer.unref();
  }

  /**
   * Another client is at work in the agent's session. Two at once would answer
   * over each other, so the run stays in the queue until the session is free.
   */
  private waitForSession(
    thread: LiveThread,
    run: Run,
    live: LiveRun,
    delayMs: number,
  ): void {
    const name = nameOf(thread.state, run);
    const busy = `${name} is still working in this session, or waits there for your answer.`;
    if (run.optional) {
      // Nobody asked the agent, and the others need not wait for it.
      const error = { code: "session_busy", message: busy } as const;
      this.finish(thread, run.id, { status: "failed", text: "", error });
      return;
    }
    live.hasWaited = true;
    const hint = `${busy} It gets this message afterwards.`;
    this.postpone(thread, run, live, delayMs, hint);
  }

  /** Puts a run back into the queue, and says why. */
  private postpone(
    thread: LiveThread,
    run: Run,
    live: LiveRun,
    delayMs: number,
    hint: string,
  ): void {
    this.beginLater(thread, run.id, live, delayMs);
    if (run.status === "queued" && run.hint === hint) return;
    // What happened to its messages is only true for that attempt.
    const {
      startedAt: _startedAt,
      startedSeq: _startedSeq,
      notice: _notice,
      ...rest
    } = run;
    this.commit(thread, {
      type: "run.saved",
      run: { ...rest, status: "queued", hint },
    });
  }

  private async begin(
    thread: LiveThread,
    runId: string,
    live: LiveRun,
  ): Promise<void> {
    const { state } = thread;
    // Turns made in the agent's own client belong before the new one.
    await this.importNews(thread, state.runs.get(runId)!.participantId);
    if (thread.live.get(runId) !== live) return; // Deleted, or shutting down.
    const { hint: _hint, notice: _notice, ...run } = state.runs.get(runId)!;
    const participant = state.participants.get(run.participantId)!;
    // The deadline can pass while importing news or waiting for a busy agent.
    const over =
      run.automatic &&
      (state.discussion?.id !== run.discussionId ||
        state.discussion?.goalState?.messageId !==
          (run.duringGoal ?? run.goalMessageId) ||
        state.discussion?.status === "ended" ||
        (state.discussion?.goalState &&
          state.discussion.tokensUsed >=
            (state.discussion.tokenBudget ?? Infinity)) ||
        expiredDiscussion(state.discussion));
    // A user may have scoped the conversation while a volunteer waited
    // for its session. Drop obsolete offers before starting inference.
    let offTopic = false;
    if (run.automatic && run.optional && state.discussion) {
      const discussion = state.discussion;
      const sideQuestion = run.duringGoal && !discussion.restart?.goal;
      const question = sideQuestion
        ? openQuestion(state, participant.id)
        : undefined;
      const current = conversation(discussion, state.messages, [
        ...state.runs.values(),
      ]);
      offTopic =
        !!(sideQuestion && question?.id !== run.triggerId) ||
        !volunteers(
          discussion,
          state.agents(),
          question ? [question] : current.messages,
          current.runs,
          state.hasAssignments(),
        ).some((p) => p.id === participant.id);
    }
    if (live.cancelRequested || participant.leftAt || over || offTopic) {
      this.finish(thread, runId, { status: "canceled", text: "" });
      return;
    }
    if (outdatedAssignment(state, run)) {
      this.finish(thread, runId, {
        status: "canceled",
        text: "",
        notice: "The task changed before it started.",
      });
      return;
    }
    if (this.isBehind(thread, run)) {
      // The agent is there again, and so is a turn that Porta had lost.
      clearTimers(live);
      thread.live.delete(runId);
      return;
    }
    if (state.runs.get(run.retryOf ?? "")?.status === "completed") {
      const notice = `${participant.name} has finished this after all, so Porta did not ask again.`;
      this.finish(thread, runId, { status: "canceled", text: "", notice });
      return;
    }

    const agent = participant.agent!;
    const adapter = this.agents.find(agent);
    if (!adapter) {
      const message = await this.whyMissing(participant);
      if (thread.live.get(runId) !== live) return;
      this.finish(thread, runId, {
        status: "failed",
        text: "",
        error: { code: "agent_unavailable", message },
      });
      return;
    }

    const { busyMs } = this.timing;
    const current = state.runs.get(runId)!;
    if (isHeldBack(run, state.discussion)) {
      const hint = "This goes on when you resume the discussion.";
      this.postpone(thread, current, live, busyMs, hint);
      return;
    }
    const [session] = sessionOf(participant);
    const seen = session && thread.seen.get(sessionKey(session));
    const wasInUse = live.wasInUse;
    live.wasInUse = seen?.isInUse;
    if (seen?.isInUse) {
      this.waitForSession(thread, current, live, busyMs);
      return;
    }
    if (wasInUse) {
      // The other client can write its last words a moment after it is done.
      this.beginLater(thread, runId, live, busyMs);
      return;
    }
    const news = new Set(
      state.unreadBy(participant.id, seen?.beside).map(({ id }) => id),
    );
    // Pending instructions retain their own turn. Reading them in an
    // unrelated conversation must not answer or execute them.
    const restart = state.discussion?.restart;
    if (restart) {
      for (const turn of restart.waiting) news.delete(turn.messageId);
      if (restart.offerId) news.delete(restart.offerId);
      if (restart.goal) {
        const goal = state.discussion?.goalState;
        if (goal?.messageId) news.delete(goal.messageId);
        if (goal?.checkpoint) news.delete(goal.checkpoint.messageId);
        if (goal?.auto) news.delete(goal.auto.requestId);
      }
    }
    // An earlier attempt can have brought more than what the human asks. And an
    // agent that nobody asks can have read the message before.
    const asked = run.messageIds.filter((id) =>
      id === run.triggerId
        ? !isOffer(run) || news.has(id)
        : state.isAskedIn(run, state.message(id)!),
    );
    const wanted = new Set([...asked, ...news]);
    const missed = state.messagesIn(participant.id, seen?.beside ?? new Set());
    // Whatever the human asks again is a request, wherever it was before.
    for (const id of asked) missed.delete(id);
    const handoff = handoffFor(
      state,
      run,
      wanted,
      (id) => this.artifact(thread.id, id),
      (id) => this.activity(thread.id, id),
    );
    const unread = state.messages.filter(
      (m) =>
        wanted.has(m.id) &&
        (!handoff ||
          (asked.includes(m.id) && m.authorId === HUMAN_ID) ||
          handoff.include(m)),
    );
    const lost = this.lostImages(thread, unread);
    const messages = unread.map((message) => withoutImages(message, lost));
    const undelivered = messages.filter(
      (message) =>
        !missed.has(message.id) && state.isAskedElsewhere(run, message),
    );
    // The human can have asked something else since the agent was picked.
    const trigger =
      (isOffer(run) &&
        !state.discussion?.resumeOfferId &&
        !run.duringGoal &&
        !run.goalMessageId &&
        openQuestion(state, participant.id)) ||
      state.message(run.triggerId)!;
    const triggerId = trigger.id;
    const bid =
      run.optional && !run.bid
        ? bidFor(
            { ...run, triggerId },
            [...state.runs.values()],
            state.discussion,
          )
        : undefined;
    // A question to anybody only counts as the human's until another agent
    // has said something: the next one may well act on that instead.
    const isNewest =
      newestFor(participant.id, state.messages)?.id === triggerId;
    const goal =
      run.automatic &&
      !run.duringGoal &&
      !state.discussion?.restart?.goal &&
      state.discussion?.goalState
        ? state.discussion
        : undefined;
    const asksHuman =
      run.bid ||
      goal ||
      run.duringGoal ||
      (run.automatic && state.discussion?.roundRobin)
        ? false
        : run.optional
          ? !!trigger.volunteers || (!!trigger.toAnybody && isNewest)
          : trigger.authorId === HUMAN_ID;
    // Bids only need to read. Automatic review does not turn an agent's
    // message into a human request, especially in another Codex window.
    const driver = driverOf(state.agents());
    const linkedTask = trigger.taskId && state.tasks.get(trigger.taskId);
    const reviewing =
      (run.takeoverOf && run.goalStep === "verify") ||
      (!run.goalStep && linkedTask && linkedTask.reviewerId === participant.id);
    const role = run.taskId
      ? run.role
      : reviewing
        ? "reviewer"
        : roleOf(participant.id, driver);
    const access = turnAccess(agent, adapter.capabilities.accessLevels, {
      role,
      bid: !!run.bid,
      direct: asksHuman,
    });
    const shared = sharedWork(thread, run, undefined, handoff?.ids);
    const work = workContext(shared);
    const { context, text, messageIds, ...prompt } = buildPrompt({
      access,
      role,
      questions: asked,
      taskId: run.taskId,
      work,
      handoff: handoff?.text(shared?.tasks),
      continuing: !!run.continueAfter,
      goal,
      goalStep: run.goalStep,
      state,
      participant,
      messages,
      undelivered: new Set(undelivered.map(({ id }) => id)),
      missed,
      optional: run.optional,
      isBid: !!run.bid,
      hasBid: !!bid,
      triggerId,
    });
    const images = this.loadImages(thread, prompt.images);
    const handedOver = unread.filter(({ id }) => messageIds.includes(id));
    const missing = new Set(
      handedOver
        .flatMap(imagesOf)
        .flatMap(({ id }) => (lost.has(id) ? id : [])),
    );
    const notice = joined(
      run.takeoverOf ? this.takeoverNotice(state, run) : undefined,
      bid?.notice,
      leftOutNotice(prompt.leftOut, prompt.imagesLeftOut),
      missing.size > 0
        ? `Porta has lost ${counted(missing.size, "picture")}, so ${participant.name} did not get ${missing.size === 1 ? "it" : "them"}.`
        : undefined,
    );
    const { nativeSessionId } = agent;
    // An agent that came back can be asked again for what it did not see since.
    const unseen = handedOver.filter(
      ({ audience }) => !audience.includes(participant.id),
    );
    this.commit(
      thread,
      {
        type: "run.saved",
        run: {
          ...run,
          triggerId,
          status: "running",
          startedAt: now(),
          startedSeq: state.seq + 1,
          access,
          ...(role ? { role } : {}),
          messageIds,
          ...(nativeSessionId ? { nativeSessionId } : {}),
          ...(notice ? { notice } : {}),
        },
      },
      ...sharing(
        participant.id,
        unseen.map(({ id }) => id),
      ),
    );
    live.lastWork = work;
    live.promptChars =
      (context?.length ?? 0) + text.length + images.length * CHARS_PER_IMAGE;
    const started = state.runs.get(runId)!;
    live.autoGoal =
      !started.duringGoal && mayPlan(state, started)
        ? autoGoalFor(state, started)
        : undefined;
    const tools = boardTools(
      thread,
      started,
      live.autoGoal,
      () =>
        !live.result &&
        (!started.goalMessageId || state.discussion?.status === "active") &&
        this.currentTurn(thread, live, started),
      (...events) => {
        if (!events.length) return;
        try {
          this.commit(thread, ...events);
        } catch {
          // A storage error can contain paths on the hub, not the agent's machine.
          throw invalid("Porta could not save the task change.");
        }
        // A planner can claim one branch and keep working on it. Other
        // Drivers need not wait for its final answer to begin theirs.
        if (started.goalMessageId && state.runs.get(runId)?.taskId)
          this.advance(thread);
      },
      (outcome, handoff) => {
        live.taskVerdict = { outcome, planner: !started.taskId, handoff };
      },
    );
    live.handle = adapter.startRun(
      {
        runId,
        nativeSessionId,
        cwd: agent.cwd,
        context,
        prompt: text,
        ...(images.length > 0 ? { images } : {}),
        promptId: promptIdOf(run),
        access,
        ...(asksHuman && role !== "reviewer" ? {} : { unasked: true }),
        ...(goal && !run.bid ? { finalOnly: true } : {}),
        ...(run.optional ? { optional: true } : {}),
        model: agent.model,
        ...(agent.effort ? { effort: agent.effort } : {}),
      },
      this.listenerFor(thread.id, runId),
      tools,
    );
  }

  /** Retried, canceled and late turns must never control the board. */
  private currentTurn(thread: LiveThread, live: LiveRun, run: Run): boolean {
    const { state } = thread;
    const { discussion } = state;
    return (
      !this.stopped &&
      !this.problem &&
      this.threads.get(thread.id) === thread &&
      thread.live.get(run.id) === live &&
      !live.cancelRequested &&
      !live.gaveUp &&
      !live.lookedUp &&
      !live.handle?.lookupOnly &&
      state.runs.get(run.id)?.startedSeq === run.startedSeq &&
      !state.participants.get(run.participantId)?.leftAt &&
      (!run.goalMessageId ||
        (!!discussion &&
          discussion.status !== "ended" &&
          discussion.id === run.discussionId &&
          discussion.goalState?.messageId === run.goalMessageId &&
          !expiredDiscussion(discussion)))
    );
  }

  private whyAway(state: ThreadState, run: Run): string {
    const { name, agent } = state.participants.get(run.participantId)!;
    const machine = this.agents.environmentName(agent!.environmentId);
    return `${machine} is offline. ${name} gets this message when it is back.`;
  }

  private takeoverNotice(state: ThreadState, run: Run) {
    const source = state.runs.get(run.takeoverOf!)!;
    return (
      nameOf(state, run) +
      " took over " +
      (run.taskId ?? "this goal") +
      " because " +
      nameOf(state, source) +
      " reached its quota."
    );
  }

  /** Says how to get an agent back that Porta does not offer any more. */
  private async whyMissing({ name, agent }: Participant): Promise<string> {
    const { environmentId, adapterId } = agent!;
    const machine = this.agents.environmentName(environmentId);
    if (!machine) {
      const advice = `${name} is not connected to Porta any more. To go on, remove ${name} from this thread and invite it again.`;
      return this.agents.problem ?? advice;
    }
    const environments = await this.agents.list();
    const offered = environments.find(({ id }) => id === environmentId)?.agents;
    // Names the others too, because whoever the line leaves out is off.
    const all = [...(offered ?? []).map((info) => info.adapterId), adapterId];
    return `${name} is off on ${machine}. To use it, set PORTA_AGENTS=${all.join(",")} in the .env file of Porta there, and restart it.`;
  }

  /** IDs of the pictures that cannot be read. The thread goes on without them. */
  private lostImages({ id }: LiveThread, messages: Message[]): Set<string> {
    const lost = messages
      .flatMap(imagesOf)
      .filter((image) => !this.store.hasImage(id, image.id));
    if (lost.length > 0) {
      console.warn(
        `[threads] ${counted(lost.length, "picture")} of ${id} cannot be read`,
      );
    }
    return new Set(lost.map((image) => image.id));
  }

  private loadImages(thread: LiveThread, images: MessageImage[]): Attachment[] {
    return images.flatMap(({ id, mimeType }) => {
      const data = this.store.readImage(thread.id, id);
      return data ? [{ mimeType, data: data.toString("base64") }] : [];
    });
  }

  // ── Run events ──

  /**
   * An adapter can keep this for as long as a machine is away. So it only knows
   * the IDs, and a deleted thread does not stay in memory because of it.
   */
  private listenerFor(threadId: string, runId: string): RunListener {
    return (event) => this.onRunEvent(threadId, runId, event);
  }

  private onRunEvent(threadId: string, runId: string, event: RunEvent): void {
    const thread = this.threads.get(threadId);
    if (this.stopped || !thread) return;
    const live = thread.live.get(runId);
    if (!live) {
      this.onLateEvent(thread, runId, event);
      return;
    }
    const recorded = this.attempt("record a run", () =>
      this.applyRunEvent(thread, thread.state.runs.get(runId)!, live, event),
    );
    if (recorded) return;
    // An agent must not go on working when nobody can see what it does.
    live.notice =
      "Porta stopped the agent, because it could not save its work.";
    this.stopAgent(thread, runId, live).catch(() => {});
  }

  /** What an agent reports after all, once Porta has given up on its run. */
  private onLateEvent(
    thread: LiveThread,
    runId: string,
    event: RunEvent,
  ): void {
    const live = thread.late.get(runId);
    if (!live) return;
    const run = thread.state.runs.get(runId)!;
    switch (event.type) {
      case "session":
      case "accepted":
      case "steer_started":
      case "usage":
        this.attempt("record a run", () =>
          this.applyRunEvent(thread, run, live, event),
        );
        return;
      case "activity":
        live.activity.set(event.id, { id: event.id, runId, item: event.item });
        return;
      case "finished":
        thread.late.delete(runId);
        this.saveUsage(thread, runId, live);
        // The answer can also have come in from the agent's session by now.
        if (run.status !== "interrupted") return;
        // This says no more than the thread does already.
        if (event.result.status === "interrupted") return;
        thread.live.set(runId, live);
        this.finish(thread, runId, event.result);
        return;
      // Nobody watches it any more, and it should not go on in any case.
      case "hint":
      case "draft":
      case "approval":
      case "approval_closed":
        return;
    }
  }

  /** Use only a finished public message, never a draft, plan, or tool log. */
  private announce(thread: LiveThread, run: Run, text: string): void {
    const { state } = thread;
    const original = state.message(run.roundId ?? run.triggerId);
    // A volunteer considering somebody else's reply can still pass. Its
    // thinking aloud must not start a new round of offers by itself.
    const sharing =
      run.roundId ||
      (state.discussion?.status === "active" &&
        !state.discussion.goal &&
        (!run.optional || original?.toAnybody) &&
        (state.discussion.open || state.discussion.roundRobin));
    const audience =
      sharing && original
        ? state
            .agents()
            .filter(
              ({ id }) => id !== run.participantId && mayRead(original, id),
            )
            .map(({ id }) => id)
        : [];
    const progress: Message | undefined = audience.length
      ? {
          id: shortId("m"),
          seq: 0,
          authorId: run.participantId,
          text,
          createdAt: now(),
          to: [],
          audience,
          runId: run.id,
          ...(run.taskId ? { taskId: run.taskId } : {}),
          progress: true,
          status: "complete",
        }
      : undefined;
    this.commit(
      thread,
      {
        type: "run.saved",
        run: {
          ...run,
          acknowledgement: text,
          ...(progress ? { progressId: progress.id } : {}),
        },
      },
      ...(progress
        ? [{ type: "message.saved" as const, message: progress }]
        : []),
    );
  }

  private applyRunEvent(
    thread: LiveThread,
    run: Run,
    live: LiveRun,
    event: RunEvent,
  ): void {
    const { state } = thread;
    live.foundAt ??= performance.now();
    switch (event.type) {
      case "session": {
        const { nativeSessionId, provisional } = event;
        live.session = event;
        const isNews = run.nativeSessionId !== nativeSessionId;
        this.commit(
          thread,
          ...(isNews
            ? [{ type: "run.saved" as const, run: { ...run, nativeSessionId } }]
            : []),
          // The agent could still forget a new one.
          ...(provisional ? [] : sessionChange(state, run, live)),
        );
        this.updateBindings(thread);
        return;
      }
      case "hint": {
        const { hint, ...rest } = run;
        const { text } = event;
        if (text === (hint ?? "")) return;
        this.commit(thread, {
          type: "run.saved",
          run: { ...rest, ...(text ? { hint: text } : {}) },
        });
        // What the run has waited for can be over now, and belongs before it.
        void this.importNews(thread, run.participantId);
        return;
      }
      case "steer_started": {
        const update = run.steers?.find((s) => s.promptId === event.promptId);
        if (!update || update.started) return;
        this.commit(thread, {
          type: "run.saved",
          run: settleSteer(run, { ...update, started: true }, true),
        });
        return;
      }
      case "accepted":
        if (run.nativeTurnId === event.nativeTurnId) return;
        this.commit(thread, ...sessionChange(state, run, live), {
          type: "run.saved",
          run: {
            ...run,
            nativeTurnId: event.nativeTurnId,
            ...(event.canSteer &&
            run.canSteer !== false &&
            live.handle?.steer &&
            !live.lookedUp &&
            !run.bid
              ? { canSteer: true }
              : {}),
          },
        });
        this.updateBindings(thread);
        return;
      case "draft":
        live.draft = live.draft.slice(0, event.offset) + event.text;
        live.draftTimer ??= setTimeout(
          () => this.sendDraft(thread, run.id, live),
          this.timing.draftMs,
        );
        return;
      case "activity": {
        const { id, item } = event;
        const activity = { id, runId: run.id, item };
        live.activity.set(id, activity);
        // Clients without board tools can still confirm a file change.
        // Neither a thought nor a late edit after a steer identifies a goal.
        if (
          live.autoGoal &&
          item.kind === "file_change" &&
          item.status === "done" &&
          !run.goalMessageId &&
          !run.steers?.length &&
          run.nativeTurnId &&
          !live.result &&
          this.currentTurn(thread, live, run) &&
          !boardRefused(state, run, true)
        ) {
          const next = live.autoGoal(run);
          if (next && next !== state.discussion)
            this.commit(thread, { type: "discussion.saved", discussion: next });
        }
        if (
          !run.bid &&
          !volunteerRound(run) &&
          !run.acknowledgement &&
          !live.cancelRequested &&
          item.kind === "agent_message" &&
          (item.status === "done" || !item.status) &&
          item.text.trim() &&
          item.text.trim() !== item.plan?.trim() &&
          item.text.trim() !== item.reasoning?.trim() &&
          !isPass(item.text, !!run.optional)
        ) {
          const text = item.text.trim().slice(0, 800);
          this.announce(thread, run, text);
          this.releaseFloor(thread, live);
        } else if (
          !run.bid &&
          item.kind === "subagent" &&
          item.action === "invoke"
        ) {
          // The delegation is a signal only. Its payload stays out of the chat.
          this.releaseFloor(thread, live);
        }
        this.broadcast(thread, { type: "activity", activity });
        return;
      }
      case "approval": {
        const { request } = event;
        // An agent repeats a request when Porta joins it again, or when an
        // answer had no effect.
        const known = state.approvalFor(run.id, request.id);
        if (known) live.unconfirmed.delete(known.id);
        live.closed.delete(request.id);
        this.saveApproval(thread, {
          id: known?.id ?? shortId("ap"),
          runId: run.id,
          participantId: run.participantId,
          request,
          status: "pending",
          requestedAt: known?.requestedAt ?? now(),
        });
        if (!run.bid) this.releaseFloor(thread, live);
        return;
      }
      case "approval_closed": {
        live.closed.add(event.approvalId);
        const approval = state.approvalFor(run.id, event.approvalId);
        if (!approval) return;
        // The agent knows better than Porta which answer counted, if any.
        const { response } = event;
        const answers = [
          approval,
          ...(live.unconfirmed.get(approval.id) ?? []),
        ];
        const end = response
          ? reported(approval, response, answers)
          : expired(approval);
        const isNews =
          end.status !== approval.status ||
          end.resolution !== approval.resolution;
        if (isNews) this.saveApproval(thread, end);
        return;
      }
      case "usage":
        live.usage.report(event.usage);
        if (isUsageDue(live, this.timing.usageMs))
          this.saveUsage(thread, run.id, live);
        return;
      case "finished": {
        const { result } = event;
        const { status, error } = result;
        const isBusy = error?.code === "session_busy";
        // The machine of an agent that is busy can be away for a moment.
        const isAway =
          live.hasWaited &&
          status === "failed" &&
          error?.code === "environment_offline";
        const isRefused = (isBusy || isAway) && !run.nativeTurnId;
        if (!isRefused || live.lookedUp) {
          const end = () => this.finish(thread, run.id, result);
          // What the agent did before, in its other window, belongs above.
          if (result.text && (run.hint || live.lookedUp)) {
            live.result = result; // Nobody can stop it any more.
            void this.importNews(thread, run.participantId).then(end);
          } else end();
          return;
        }
        live.promptChars = 0; // The agent did not take it.
        if (live.cancelRequested) {
          this.finish(thread, run.id, { status: "canceled", text: "" });
          return;
        }
        live.handle = undefined;
        const delayMs = Math.min(
          this.timing.busyMs * 2 ** ++live.refusals,
          MAX_BUSY_MS,
        );
        if (isBusy) this.waitForSession(thread, run, live, delayMs);
        else
          this.postpone(thread, run, live, delayMs, this.whyAway(state, run));
        return;
      }
    }
  }

  private sendDraft(thread: LiveThread, runId: string, live: LiveRun): void {
    live.draftTimer = undefined;
    const { sentDraft } = live;
    const run = thread.state.runs.get(runId)!;
    if (run.bid) return;
    const draft = canPass(thread.state, run)
      ? visibleDraft(live.draft, !!run.optional)
      : live.draft;
    if (draft === sentDraft) return;
    const shorter = Math.min(draft.length, sentDraft.length);
    let offset = 0;
    while (offset < shorter && draft[offset] === sentDraft[offset]) offset++;
    live.sentDraft = draft;
    this.broadcast(thread, {
      type: "draft",
      runId,
      offset,
      text: draft.slice(offset),
    });
  }

  /** Saves the approval and whether its run still waits for the human. */
  private saveApproval(thread: LiveThread, approval: ThreadApproval): void {
    const { state } = thread;
    const run = state.runs.get(approval.runId)!;
    const live = thread.live.get(run.id);
    const waiting =
      approval.status === "pending" ||
      state.pendingApprovals(run.id).some(({ id }) => id !== approval.id);
    const before = state.approvals.get(approval.id)?.status;
    this.commit(
      thread,
      { type: "approval.saved", approval },
      {
        type: "run.saved",
        run: { ...run, status: waiting ? "waiting" : "running" },
      },
    );
    // After a restart, Porta closes the requests until the agent repeats them.
    const isRepeated = before === "expired" && live?.lookedUp && !live.lostAt;
    if (approval.status === "pending" && before !== "pending" && !isRepeated)
      this.tell({ type: "asked", thread: state.thread(), approval });
  }

  /** Saves what a run has used so far. It would be lost with this process. */
  private saveUsage(thread: LiveThread, runId: string, live: LiveRun): void {
    const { state } = thread;
    const run = state.runs.get(runId)!;
    const usage = live.usage.total(estimateUsage(live.promptChars, live.draft));
    if (!usage || usage.totalTokens <= (run.usage?.totalTokens ?? 0)) return;
    live.usageSavedAt = performance.now();
    const counted: Run = { ...run, usage };
    const discussion = discussionAfterUsage(state.discussion, run, counted);
    this.attempt("save what a run has used", () =>
      this.commit(
        thread,
        { type: "run.saved", run: counted },
        ...(discussion
          ? [{ type: "discussion.saved" as const, discussion }]
          : []),
      ),
    );
  }

  /**
   * Ends a run in progress. The first result counts, unless Porta had to give
   * up on the agent and the agent reports one after all.
   */
  private finish(
    thread: LiveThread,
    runId: string,
    latest: RunResult,
    gaveUp = false,
  ): void {
    const live = thread.live.get(runId);
    if (!live) return;
    if (live.steering && !gaveUp) {
      live.result = latest;
      void live.steering.then(() => this.finish(thread, runId, latest));
      return;
    }
    clearTimers(live);
    if (!live.result || live.gaveUp) {
      live.result = latest;
      live.gaveUp = gaveUp;
    }
    const { notice = live.result.notice } = live;
    const result = { ...live.result, notice };
    const run = thread.state.runs.get(runId)!;
    const saved = this.attempt("save how a run ended", () =>
      this.closeRun(
        thread,
        run,
        live.lookedUp
          ? afterLookUp(thread.state, run, result, !!live.session)
          : result,
        {
          usage: live.usage.total(estimateUsage(live.promptChars, result.text)),
          steps: live.activity.size || run.steps,
        },
      ),
    );
    if (!saved) {
      // Only this process knows the answer, so it must not let go of it.
      live.saveTimer = setTimeout(
        () => this.finish(thread, runId, result, live.gaveUp),
        this.timing.retryMs,
      );
      return;
    }
    thread.live.delete(runId);
    if (live.gaveUp) thread.late.set(runId, live);
    this.attempt("save what an agent did", () =>
      this.store.appendActivity(thread.id, runId, [...live.activity.values()]),
    );
    this.advance(thread);
    // Lost once more. This finds out whether the agent is away again.
    if (thread.askedAgain.has(runId) && isLost(thread.state.runs.get(runId)!))
      void this.importNews(thread, run.participantId);
  }

  /** Posts the answer, if there is one, and records how the run ended. */
  private closeRun(
    thread: LiveThread,
    run: Run,
    result: RunResult,
    facts: Pick<Run, "usage" | "steps"> = {},
  ): void {
    const { state } = thread;
    const live = thread.live.get(run.id);
    const unsafeTransfer =
      result.error?.code === "quota_exhausted" &&
      (!live ||
        !this.currentTurn(thread, live, run) ||
        isLost(run) ||
        outdatedAssignment(state, run) ||
        live.unconfirmed.size ||
        unsafeActions(state, run, live.activity.values()));
    const pause = unsafeTransfer
      ? "Check the previous attempt before continuing after a quota limit."
      : (run.goalMessageId ||
            state.discussion?.goalState?.auto?.runId === run.id) &&
          result.status === "completed"
        ? live?.lookedUp || live?.handle?.lookupOnly
          ? "The goal reply was recovered after losing the connection."
          : live?.cancelRequested
            ? "You stopped a goal turn."
            : boardRefused(state, run, true)
              ? "Task operation declined or unconfirmed."
              : undefined
        : undefined;
    const current =
      run.goalMessageId &&
      !pause &&
      live &&
      result.status === "completed" &&
      this.currentTurn(thread, live, run);
    const plan = reportedPlan(state, run, result.text, !!current);
    if (plan) result = { ...result, text: plan.text };
    // To say how much it wants to speak is nothing for the thread either.
    const passed =
      !!run.bid ||
      (canPass(state, run) &&
        isPass(result.text, !!run.optional, result.status === "completed"));
    const reply =
      result.text.trim() && !passed ? replyOf(state, run, result) : undefined;
    // What an agent only thought before it passed is of no use to anybody.
    const isWorthReading =
      !passed || (live && [...live.activity.values()].some(isAction));
    const { error: _error, hint: _hint, ...rest } = withoutLiveInput(run);
    const missed = missedQuestions(state, run);
    const notice = joined(
      run.notice,
      result.notice,
      result.status === "completed" && missed.length
        ? `Delivery of ${counted(missed.length, "follow-up")} was not confirmed before this reply.`
        : undefined,
    );
    // An agent that Porta has lost can go on, and nobody counts that.
    const usage =
      facts.usage && isLost(result)
        ? { ...facts.usage, estimated: true }
        : facts.usage;
    const optIn = !!(
      run.bid &&
      run.roundId &&
      state.message(run.roundId)?.volunteers
    );
    // Preserve the reported score for history, but never count a vote that
    // finishes after its deadline, cancellation or recovery.
    const ignored =
      run.roundId &&
      run.bid &&
      (!live ||
        live.released ||
        !isUnfinished(run) ||
        !this.currentTurn(thread, live, run));
    const ended: Run = {
      ...rest,
      status: result.status,
      ...(missed.length ? { missedMessageIds: missed } : {}),
      finishedAt: now(),
      ...(usage ? { usage } : {}),
      ...(facts.steps && isWorthReading
        ? {
            steps: facts.steps,
            counts: live?.activity.size
              ? activityCounts(live.activity.values())
              : run.counts,
          }
        : {}),
      ...(reply ? { replyId: reply.id } : {}),
      ...(run.bid && result.status === "completed"
        ? {
            bid: {
              confidence: confidenceIn(result.text, optIn),
              ...(ignored && { ignored: true as const }),
            },
          }
        : {}),
      ...(result.error ? { error: result.error } : {}),
      ...(notice ? { notice } : {}),
    };
    const isOldNews = live !== undefined && wasOver(run, live);
    const speaker =
      optIn &&
      ended.status === "completed" &&
      (countedConfidence(ended) ?? 0) > 0
        ? {
            ...newRun(run.participantId, run.triggerId),
            roundId: run.roundId,
            optional: true,
          }
        : undefined;
    // Nothing has happened since Porta lost it, so the thread must not look
    // like it.
    const isUnchanged = isOldNews && ended.status === "interrupted";
    if (isUnchanged) ended.finishedAt = live.lostAt;
    const wasStopped = live?.cancelRequested && ended.status === "canceled";
    // A redacted control suffix must not promote a preceding example to a verdict.
    const evidence =
      run.automatic && state.discussion?.goalState && reply
        ? report(reply.text)
        : undefined;
    const status = plan
      ? plan.status
      : run.taskId && evidence?.evidence
        ? taskStatus(
            live?.taskVerdict?.outcome,
            evidence.status,
            live?.taskVerdict?.planner,
          )
        : evidence?.status;
    const task =
      current && !isOldNews && !plan
        ? taskAfterRun(state, run, ended, reply, status)
        : undefined;
    if (
      current &&
      !isOldNews &&
      !plan &&
      reply &&
      live?.taskVerdict?.handoff &&
      !outdatedAssignment(state, run)
    )
      ended.handoff = live.taskVerdict.handoff;
    const discussion = discussionAfterRun(
      state,
      state.participants.get(run.participantId)!,
      // The human may have resumed the discussion since.
      isOldNews || wasStopped ? { ...run, status: "interrupted" } : run,
      ended,
      reply,
      status,
      pause,
    );
    this.commit(
      thread,
      ...state.pendingApprovals(run.id).map((approval): ThreadEventBody => ({
        type: "approval.saved",
        // A lost answer counts as long as nobody can tell.
        approval:
          live?.unconfirmed.get(approval.id)?.at(-1) ?? expired(approval),
      })),
      ...(reply ? [{ type: "message.saved" as const, message: reply }] : []),
      { type: "run.saved", run: ended },
      ...(speaker ? [{ type: "run.saved" as const, run: speaker }] : []),
      ...(plan?.events ?? []),
      ...(task ? [{ type: "task.saved" as const, task }] : []),
      ...(discussion
        ? [
            {
              type: "discussion.saved" as const,
              discussion:
                plan?.error && discussion.status === "paused"
                  ? { ...discussion, note: plan.error }
                  : discussion,
            },
          ]
        : []),
    );
    if (isUnfinished(run) && !isUnchanged) thread.justEnded.add(run.id);
  }

  // ── Runs that Porta lost track of ──

  /** Asks how a run went, or joins it again. Never sends its prompt again. */
  private lookUp(thread: LiveThread, run: Run, lostAt?: string): void {
    const { state } = thread;
    const live = newLiveRun(run.usage);
    live.lookedUp = true;
    live.lostAt = lostAt;
    thread.live.set(run.id, live);
    this.watchFloor(thread, run, live);
    const participant = state.participants.get(run.participantId)!;
    const agent = participant.agent!;
    const adapter = this.agents.find(agent);
    if (!adapter) {
      // Asked again as soon as Porta knows the agent again.
      const error = notReached(state, run, "environment_offline");
      this.finish(thread, run.id, { status: "interrupted", text: "", error });
      return;
    }
    // A request that is still open comes in again.
    this.attempt("close a request", () => {
      for (const approval of state.pendingApprovals(run.id))
        this.saveApproval(thread, expired(approval));
    });
    live.handle = adapter.recoverRun(
      {
        runId: run.id,
        nativeSessionId: run.nativeSessionId,
        nativeTurnId: run.nativeTurnId,
        promptId: promptIdOf(run),
        ...knownUpdates([run]),
      },
      this.listenerFor(thread.id, run.id),
    );
    if (!run.stopRequestedAt && !participant.leftAt) return;
    // Whether the agent has heard of that is as unclear as the rest.
    live.cancelRequested = true;
    this.stopAgent(thread, run.id, live).catch(() => {});
  }

  /** A machine is back. Its agents may have gone on without Porta. */
  private lookUpLostRuns(environmentId: string): void {
    for (const thread of this.threads.values()) {
      for (const participant of thread.state.participants.values()) {
        if (participant.agent?.environmentId === environmentId)
          this.lookUpLostRunsOf(thread, participant);
      }
    }
  }

  /**
   * @param asked Given when the agent's session was just read. Leaves out the
   *   runs in it, and adds those that are looked up.
   */
  private lookUpLostRunsOf(
    thread: LiveThread,
    { id, agent }: Participant,
    asked?: Set<string>,
  ): void {
    const { state } = thread;
    const runs = state.runsOf(id);
    // A run in the queue can be waiting for the very one that was lost.
    const isAtWork = runs.some(
      (run) => isUnfinished(run) && run.status !== "queued",
    );
    if (!this.agents.find(agent!) || isAtWork) return;
    for (const lost of runs) {
      // The agent was not ready for the session yet, or the wrong one was asked.
      const isBack =
        asked !== undefined &&
        isGone(lost) &&
        lost.nativeSessionId === agent?.nativeSessionId;
      // Its agent still has a way to report by itself.
      if (!(state.canLookUp(lost) || isBack) || thread.late.has(lost.id))
        continue;
      if (asked?.has(lost.id)) continue;
      if (this.lookUpAgain(thread, lost)) asked?.add(lost.id);
    }
  }

  private lookUpAgain(thread: LiveThread, lost: Run): boolean {
    return this.attempt("look up a run", () => {
      const { error: _error, finishedAt: lostAt, ...run } = lost;
      this.commit(thread, {
        type: "run.saved",
        run: { ...run, status: "running" },
      });
      this.lookUp(thread, thread.state.runs.get(lost.id)!, lostAt);
    });
  }

  // ── Native sessions ──

  /**
   * Brings the thread up to date with an agent's own session. Never rejects:
   * the thread works without news from an agent that cannot be reached.
   */
  private async importNews(
    thread: LiveThread,
    participantId: string,
  ): Promise<void> {
    const { state, askedAgain } = thread;
    let isReachable = false;
    try {
      isReachable = await this.copyNews(thread, participantId);
    } catch (err) {
      // Nobody waits for this, so nobody else would catch it.
      console.error(`[threads] could not read a session: ${messageOf(err)}`);
    }
    if (this.stopped || this.threads.get(thread.id) !== thread) return;
    if (isReachable) {
      // Only once. As long as the agent is there, its answer stays the same.
      const participant = state.participants.get(participantId)!;
      this.lookUpLostRunsOf(thread, participant, askedAgain);
    } else {
      for (const { id } of state.runsOf(participantId)) askedAgain.delete(id);
    }
  }

  /** Returns false when the agent's session cannot be read. */
  private async copyNews(
    thread: LiveThread,
    participantId: string,
  ): Promise<boolean> {
    const { state } = thread;
    const participant = state.participants.get(participantId)!;
    const adapter = this.agents.find(participant.agent!);
    const [session] = sessionOf(participant);
    if (!adapter || !session || participant.leftAt) return false;
    const key = sessionKey(session);
    thread.checkedAt.set(participantId, performance.now());

    let history: SessionHistory | null = null;
    let limit = 0;
    const updates = knownUpdates(
      state
        .runsOf(participantId)
        .filter((r) => r.nativeSessionId === session.nativeSessionId),
    );
    for (limit of REFRESH_TURNS) {
      try {
        history = await withTimeout(
          adapter.readSession(session.nativeSessionId, {
            ...updates,
            limit,
            unlessRevision: thread.seen.get(key)?.revision,
          }),
          this.timing.readMs,
        );
      } catch {
        if (history) break; // What the last attempt returned is better than nothing.
        // Nobody can say any more. The agent itself finds out when it is asked.
        const seen = thread.seen.get(key);
        if (seen) Object.assign(seen, { isInUse: false, revision: "" });
        return false;
      }
      if (
        !history?.truncated ||
        oldestKnownTurn(state, participant, history.turns) >= 0
      )
        break;
    }
    if (!history) return true;
    // What comes after the turn of an open run belongs below its answer.
    const open = state
      .runsOf(participantId)
      .find(({ id }) => thread.live.has(id));
    const end = history.turns.findIndex(({ id }) => id === open?.nativeTurnId);
    if (end >= 0) {
      const turns = history.turns.slice(0, end);
      history = { ...history, turns, revision: "" };
    }
    const turns = lacksImages(state, participant, history.turns)
      ? await this.addImages(
          adapter,
          session.nativeSessionId,
          limit,
          history,
          updates.steerKeys,
        )
      : history.turns;
    if (this.stopped || this.threads.get(thread.id) !== thread) return true;
    // The agent can have left by now, or gone on in another session.
    const current = state.participants.get(participantId)!;
    if (
      current.leftAt ||
      !sessionOf(current).some((s) => sessionKey(s) === key)
    )
      return true;
    this.attempt("copy turns from a session", () => {
      this.commit(thread, ...this.newMessages(thread, current, turns));
      for (const { run, turn } of finishedAfterAll(
        state,
        participantId,
        history.turns,
      )) {
        this.closeRun(
          thread,
          run,
          { status: "completed", text: turn.answer },
          run,
        );
      }
      const { revision, isInUse = false, beside } = history;
      thread.seen.set(key, { revision, isInUse, beside: new Set(beside) });
    });
    this.advance(thread);
    return true;
  }

  private newMessages(
    thread: LiveThread,
    participant: Participant,
    turns: SessionTurn[],
  ): ThreadEventBody[] {
    const copied = thread.state.messages.filter(
      ({ native }) => native?.participantId === participant.id,
    );
    const chars = sum(
      copied.map(({ text }) => MEMORY_PER_MESSAGE + text.length),
    );
    // Another machine could otherwise fill the memory, one look after another.
    if (chars > MAX_COPIED_CHARS)
      throw new Error(`The session of ${participant.name} is too large.`);
    const imageBytes = sum(copied.flatMap(imagesOf).map(({ bytes }) => bytes));
    return importTurns(thread.state, participant, turns, (images) =>
      imageBytes > MAX_COPIED_IMAGE_BYTES
        ? []
        : this.saveImages(
            thread,
            images.flatMap((image) => readImage(image) ?? []),
          ),
    );
  }

  /**
   * Reads a history again, now with its pictures. They can be large, so nobody
   * should do this without need. The thread can do without them.
   */
  private async addImages(
    adapter: AgentAdapter,
    nativeSessionId: string,
    limit: number,
    { turns }: SessionHistory,
    steerKeys?: string[],
  ): Promise<SessionTurn[]> {
    try {
      const history = await withTimeout(
        adapter.readSession(nativeSessionId, {
          limit,
          withImages: true,
          steerKeys,
        }),
        this.timing.readMs,
      );
      const found = new Map(history?.turns.map((turn) => [turn.id, turn]));
      return turns.map((turn) => {
        const { images, missingImages } = found.get(turn.id) ?? turn;
        return { ...turn, images, missingImages };
      });
    } catch (err) {
      console.warn(
        `[threads] could not read the pictures of a session: ${messageOf(err)}`,
      );
      return turns;
    }
  }

  private existingThread(
    request: CreateThreadRequest,
  ): CreateThreadResponse | undefined {
    const { agents, message } = request;
    const id =
      (message && this.threadWithMessage(message.clientMessageId)) ??
      (agents.length === 1 ? this.boundThread(agents[0]) : undefined);
    if (!id) return undefined;
    if (message) this.post(id, message);
    return { thread: this.require(id).state.summary(), created: false };
  }

  private threadWithMessage(clientMessageId: string): string | undefined {
    for (const { id, state } of this.threads.values()) {
      if (state.messageFor(clientMessageId)) return id;
    }
    return undefined;
  }

  private boundThread(invite: AgentInvite): string | undefined {
    const { nativeSessionId } = invite;
    return nativeSessionId
      ? this.threadFor({ ...invite, nativeSessionId })
      : undefined;
  }

  /** Two threads that continue one session would mix up their questions. */
  private assertUnbound(invite: AgentInvite): void {
    if (this.boundThread(invite)) {
      throw conflict(
        "session_in_use",
        "This session already continues in a thread.",
      );
    }
  }

  private updateBindings(thread: LiveThread): void {
    this.releaseBindings(thread);
    for (const ref of thread.state.agents().flatMap(sessionOf)) {
      this.bindings.set(sessionKey(ref), thread.id);
    }
  }

  private releaseBindings(thread: LiveThread): void {
    for (const [key, id] of this.bindings) {
      if (id === thread.id) this.bindings.delete(key);
    }
  }

  private async prepare(invite: AgentInvite): Promise<PreparedInvite> {
    const adapter = this.agents.find(invite);
    if (!adapter) throw notFound("agent");
    const { nativeSessionId, cwd } = invite;
    if (!nativeSessionId && !adapter.capabilities.newSessions)
      throw invalid(`${adapter.name} cannot start a new session from Porta.`);
    invite = {
      ...invite,
      access: invite.access ?? usualAccess(adapter.capabilities.accessLevels),
    };
    checkAccess(adapter, invite.access);
    try {
      if (!nativeSessionId) {
        // The folder cannot be changed any more once the agent is in a thread.
        const folder =
          cwd && adapter.checkFolder ? await adapter.checkFolder(cwd) : cwd;
        return { invite: { ...invite, cwd: folder }, adapter };
      }
      const history = await withTimeout(
        adapter.readSession(nativeSessionId, { limit: IMPORT_TURNS }),
        this.timing.importMs,
        adapter.name,
      );
      return { invite, adapter, history: history ?? undefined };
    } catch (err) {
      throw fromAdapter(err);
    }
  }

  private async prepareImages(
    prepared: PreparedInvite,
  ): Promise<PreparedInvite> {
    const { invite, adapter, history } = prepared;
    if (!history?.turns.some((turn) => questionIn(turn).missingImages > 0))
      return prepared;
    const turns = await this.addImages(
      adapter,
      invite.nativeSessionId!,
      IMPORT_TURNS,
      history,
    );
    return { ...prepared, history: { ...history, turns } };
  }

  // ── Helpers ──

  private commit(thread: LiveThread, ...bodies: ThreadEventBody[]): void {
    this.assertAvailable();
    if (bodies.length === 0) return;
    bodies.push(...invalidatedAssignments(thread.state, bodies));
    const at = now();
    const events = bodies.map((body, index): ThreadEvent => {
      const seq = thread.state.seq + index + 1;
      return body.type === "message.saved"
        ? { ...body, message: thread.state.placed(body.message, seq), seq, at }
        : { ...body, seq, at };
    });
    saved(() => this.store.append(thread.id, events));
    for (const event of events) {
      thread.state.apply(event);
      if (event.type === "discussion.saved") this.watchDeadline(thread);
      thread.recent.push(event);
      this.broadcast(thread, eventFrame(thread.state, event));
    }
    if (thread.recent.length > RECENT_EVENTS * 2) {
      thread.recent = thread.recent.slice(-RECENT_EVENTS);
    }
  }

  private broadcast(thread: LiveThread, frame: ThreadFrame): void {
    for (const send of thread.subscribers) send(frame);
  }

  private tell(news: ThreadNews): void {
    this.attempt("pass on what has happened", () => this.onNews?.(news));
  }

  /**
   * For work that no request waits for. A failure there, most likely a full
   * disk, must not take the whole server down.
   */
  private attempt(what: string, work: () => void): boolean {
    try {
      work();
      return true;
    } catch (err) {
      console.error(`[threads] could not ${what}: ${messageOf(err)}`);
      return false;
    }
  }

  private require(threadId: string): LiveThread {
    this.assertAvailable();
    const thread = this.threads.get(threadId);
    if (thread) return thread;
    const damage = this.damaged.get(threadId);
    if (damage) throw conflict("thread_damaged", damage);
    throw notFound("thread");
  }

  /** The thread may have been deleted while the caller waited. */
  private assertCurrent(thread: LiveThread): void {
    if (this.require(thread.id) !== thread) throw notFound("thread");
  }
}

// ── Threads and participants ──

interface PreparedInvite {
  invite: AgentInvite;
  adapter: AgentAdapter;
  /** What the invited session contains so far. */
  history?: SessionHistory;
}

function newLiveThread(id: string): LiveThread {
  return {
    id,
    state: new ThreadState(),
    recent: [],
    subscribers: new Set(),
    live: new Map(),
    late: new Map(),
    seen: new Map(),
    checkedAt: new Map(),
    askedAgain: new Set(),
    justEnded: new Set(),
  };
}

/** Two agents in one session would answer over each other. */
function assertDistinct(invites: AgentInvite[]): void {
  const keys = invites.flatMap(({ nativeSessionId, ...agent }) =>
    nativeSessionId ? [sessionKey({ ...agent, nativeSessionId })] : [],
  );
  if (new Set(keys).size < keys.length)
    throw invalid("Choose each session only once.");
}

/** The agent that last had this session in the thread, and has left with it. */
function formerOwner(
  { participants }: ThreadState,
  { nativeSessionId, ...agent }: AgentInvite,
): Participant | undefined {
  if (!nativeSessionId) return undefined;
  const key = sessionKey({ ...agent, nativeSessionId });
  return [...participants.values()]
    .filter(
      (one) =>
        one.leftAt &&
        sessionOf(one).some((session) => sessionKey(session) === key),
    )
    .at(-1);
}

function newParticipant(
  prepared: PreparedInvite,
  existing: Participant[],
  joining: boolean,
  former?: Participant,
): Participant {
  const { invite, adapter, history } = prepared;
  const joinedAfterTurn = joining && history?.turns.at(-1)?.id;
  const { name, handle } = former ?? participantName(adapter, existing);

  // A new agent works in the same folder as the others on its machine.
  const neighbor = existing.find(
    ({ agent }) => agent?.environmentId === invite.environmentId && agent.cwd,
  );
  const cwd =
    history?.session.project?.path ?? invite.cwd ?? neighbor?.agent?.cwd;
  return {
    id: former?.id ?? shortId("p"),
    kind: "agent",
    name,
    handle,
    joinedAt: now(),
    agent: {
      environmentId: invite.environmentId,
      adapterId: invite.adapterId,
      ...(invite.nativeSessionId
        ? { nativeSessionId: invite.nativeSessionId }
        : {}),
      ...(cwd ? { cwd } : {}),
      ...(invite.model ? { model: invite.model } : {}),
      ...(invite.effort ? { effort: invite.effort } : {}),
      ...(joinedAfterTurn ? { joinedAfterTurn } : {}),
      access: invite.access ?? "ask",
      ...(invite.driver ? { driver: true } : {}),
    },
  };
}

/** Save alongside the new assignment, so two people never own the work. */
function assignDriver(
  state: ThreadState,
  driverId?: string,
): ThreadEventBody[] {
  // A reserved goal task already has its role, even while its session is busy.
  if (
    state
      .unfinishedRuns()
      .some(
        (r) =>
          (r.startedAt && !r.bid) ||
          (r.automatic && r.taskId && r.goalMessageId),
      )
  )
    throw conflict(
      "agent_busy",
      "Stop current work or wait for it to finish before changing the Driver.",
    );
  const changes: ThreadEventBody[] = [];
  if (!driverId) return changes;
  const discussion = state.discussion;
  const goal = discussion?.goalState;
  if (discussion && goal && discussion.status !== "ended") {
    if (!goal.team.includes(driverId))
      throw invalid("Choose a Driver from the goal team.");
    if (goal.checking && goal.checkpoint?.participantId === driverId)
      changes.push({
        type: "discussion.saved",
        discussion: {
          ...discussion,
          goalState: { ...goal, checking: false },
        },
      });
  }
  for (const other of state.agents()) {
    if (
      other.id === driverId ||
      !(other.agent?.driver || other.agent?.fullAccessInDiscussion)
    )
      continue;
    const {
      driver: _driver,
      fullAccessInDiscussion: _full,
      ...settings
    } = other.agent;
    changes.push({
      type: "participant.saved",
      participant: { ...other, agent: settings },
    });
  }
  return changes;
}

/** An agent without levels goes by its own settings, whatever Porta says. */
function checkAccess(
  { name, capabilities }: AgentAdapter,
  access: AccessLevel | undefined,
): void {
  const { accessLevels } = capabilities;
  if (!access || accessLevels.length === 0) return;
  if (!accessLevels.some(({ level }) => level === access))
    throw invalid(`${name} does not have this access level.`);
}

function requireAgent(
  { state }: LiveThread,
  participantId: string,
): Participant {
  const participant = state.participants.get(participantId);
  if (participant?.kind !== "agent" || participant.leftAt)
    throw notFound("participant");
  return participant;
}

const nameOf = (state: ThreadState, run: Run) =>
  state.participants.get(run.participantId)!.name;

// ── Messages ──

/** Returns the pictures of a message that Porta can take as it is. */
function checkMessage({
  text,
  images,
  volunteers,
  parallel,
  followUp,
}: PostMessageRequest): CheckedImage[] {
  if (volunteers && (parallel || followUp))
    throw invalid("Volunteers cannot run in parallel or interrupt a turn.");
  if (!text.trim() && !images?.length) throw invalid("Write a message first.");
  if (text.length > MAX_MESSAGE_CHARS) {
    throw invalid(
      `A message can have at most ${MAX_MESSAGE_CHARS} characters.`,
    );
  }
  return checkImages(images ?? []);
}

/** Who should answer: the chosen agents, or else whom the text speaks to. */
function recipientsOf(
  state: ThreadState,
  request: PostMessageRequest,
): string[] {
  const agents = state.agents();
  if (request.to) {
    const active = new Set(agents.map((agent) => agent.id));
    if (request.to.some((id) => !active.has(id))) {
      throw invalid("One of the chosen agents is not in this thread any more.");
    }
    return [...new Set(request.to)];
  }
  const mentioned = findMentions(request.text, agents);
  if (mentioned.length > 0) return mentioned.map((agent) => agent.id);
  const repliedTo =
    request.replyTo && state.message(request.replyTo.messageId)?.authorId;
  if (agents.some((agent) => agent.id === repliedTo)) return [repliedTo!];
  if (request.volunteers) return agents.map(({ id }) => id);
  // Whoever brings several agents into a new thread wants to hear all of them.
  const isFirst = state.messages.length === 0;
  const driver = driverOf(agents);
  if (!isFirst && driver) return [driver.id];
  return agents.length === 1 || isFirst ? agents.map(({ id }) => id) : [];
}

function selectMessages(state: ThreadState, share: ShareSelection): string[] {
  if (share.mode === "none") return [];
  // The browser may have loaded only the latest page. Native conversations
  // are visible to the human here but are not part of a thread invitation.
  if (share.mode === "thread")
    return state.messages
      .filter((message) => !message.native)
      .map(({ id }) => id);
  if (share.mode === "all") return state.messages.map((message) => message.id);
  const wanted = new Set(share.messageIds);
  const found = state.messages.filter((message) => wanted.has(message.id));
  if (found.length !== wanted.size) throw notFound("message");
  return found.map((message) => message.id);
}

function sharing(
  participantId: string,
  messageIds: string[],
): ThreadEventBody[] {
  return messageIds.length > 0
    ? [{ type: "messages.shared", participantId, messageIds }]
    : [];
}

/** Keep the source with the pin on the wire, not a second copy in the log. */
function eventFrame(state: ThreadState, event: ThreadEvent): ThreadFrame {
  const frame = { type: "event" as const, event };
  if (event.type !== "artifact.saved") return frame;
  const run = state.runs.get(event.artifact.runId)!;
  const approvals = [...state.approvals.values()].filter(
    (approval) => approval.runId === run.id,
  );
  return { ...frame, source: { run, approvals } };
}

function pageOf(
  state: ThreadState,
  messages: Message[],
  extraRuns: Run[] = [],
) {
  const ids = new Set(messages.map((message) => message.id));
  const extra = new Set(extraRuns);
  const runs = [...state.runs.values()].filter(
    (run) =>
      [
        run.triggerId,
        run.replyId,
        ...run.messageIds,
        ...(run.steers ?? []).map((s) => s.messageId),
      ].some((id) => id && ids.has(id)) || extra.has(run),
  );
  const runIds = new Set(runs.map((run) => run.id));
  return {
    messages,
    runs,
    approvals: [...state.approvals.values()].filter(({ runId }) =>
      runIds.has(runId),
    ),
  };
}

/** An agent's answer as a message in the thread. */
function replyOf(
  state: ThreadState,
  run: Run,
  { text, status }: RunResult,
): Message {
  const authorId = run.participantId;
  // The first part of the answer may be in the thread already. An agent that
  // came later sees neither part, unless the human shares it.
  const earlier = run.replyId ? state.message(run.replyId) : undefined;
  const others = state
    .agents()
    .filter(
      ({ id }) =>
        id !== authorId && (!earlier || earlier.audience.includes(id)),
    );
  // Only messages the agent has seen, or a quote would reveal the others.
  const quoted = findQuotedMessage(
    text,
    state.messages.filter(
      (message) => message.authorId !== authorId && mayRead(message, authorId),
    ),
  );
  const mentioned = findMentions(text, others, "agent").map(
    (agent) => agent.id,
  );
  const quotedAuthor = quoted && state.message(quoted.messageId)?.authorId;
  const taskId = taskFor(run, state.message(run.triggerId));
  // Volunteers can explicitly address a teammate. Quoting an earlier
  // speaker still links the reply without inviting them to speak again.
  const to =
    mentioned.length > 0 || volunteerRound(run)
      ? mentioned
      : others
          .filter((agent) => agent.id === quotedAuthor)
          .map((agent) => agent.id);
  return {
    id: earlier?.id ?? shortId("m"),
    seq: earlier?.seq ?? 0,
    authorId,
    text,
    createdAt: earlier?.createdAt ?? now(),
    to,
    audience: others.map((agent) => agent.id),
    replyTo: quoted ?? { messageId: run.triggerId },
    ...(taskId ? { taskId } : {}),
    runId: run.id,
    status: status === "completed" ? "complete" : "interrupted",
  };
}

// ── Runs ──

const newRunId = () => `run_${randomUUID()}`;

function newRun(participantId: string, triggerId: string): Run {
  return {
    id: newRunId(),
    participantId,
    status: "queued",
    triggerId,
    automatic: false,
    access: "ask",
    messageIds: [triggerId],
    createdAt: now(),
  };
}

/** A native client may record live corrections as separate turns. */
function knownUpdates(runs: Run[]) {
  const steerKeys = runs.flatMap(
    (run) => run.steers?.flatMap((s) => s.inputKey ?? []) ?? [],
  );
  return steerKeys.length ? { steerKeys } : {};
}

/** Only a direct correction makes a voluntary reply mandatory. */
const canPass = (
  state: ThreadState,
  { automatic, optional, steers }: Run,
): boolean =>
  (automatic || !!optional) &&
  !steers?.some(
    (s) => s.status === "accepted" && !state.message(s.messageId)?.toAnybody,
  );

/** The human has paused the discussion that a turn belongs to. */
const isHeldBack = (
  { automatic, discussionId }: Run,
  discussion: Discussion | undefined,
): boolean =>
  automatic &&
  discussion?.id === discussionId &&
  discussion?.status === "paused";

const isAction = ({ item }: RunActivity): boolean =>
  item.kind !== "agent_message";

/** `usage` is what an earlier process, or an earlier attempt, knew of. */
function newLiveRun(usage?: TokenUsage): LiveRun {
  const begunAt = performance.now();
  return {
    cancelRequested: false,
    released: false,
    refusals: 0,
    lookedUp: false,
    begunAt,
    gaveUp: false,
    draft: "",
    sentDraft: "",
    unconfirmed: new Map(),
    closed: new Set(),
    activity: new Map(),
    usage: new RunUsage(usage),
    usageSavedAt: begunAt,
    promptChars: 0,
  };
}

/** Whatever the agent still reports about a run has no place to go. */
function abandon(run: LiveRun): void {
  clearTimers(run);
  run.handle?.cancel().catch(() => {});
}

function clearTimers(live: LiveRun): void {
  clearTimeout(live.draftTimer);
  clearTimeout(live.floorTimer);
  clearTimeout(live.cancelTimer);
  clearTimeout(live.waitTimer);
  clearTimeout(live.saveTimer);
}

/** Saves the session an agent reported, if it is not the known one. */
function sessionChange(
  state: ThreadState,
  run: Run,
  live: LiveRun,
): ThreadEventBody[] {
  const participant = state.participants.get(run.participantId)!;
  const agent = participant.agent!;
  if (!live.session || live.session.nativeSessionId === agent.nativeSessionId)
    return [];
  // A run can report so late that the agent has gone on in another session.
  const started = state.runsOf(run.participantId).filter((r) => r.startedAt);
  if (started.at(-1)?.id !== run.id) return [];
  const { nativeSessionId, cwd = agent.cwd } = live.session;
  return [
    {
      type: "participant.saved",
      participant: {
        ...participant,
        agent: { ...agent, nativeSessionId, ...(cwd ? { cwd } : {}) },
      },
    },
  ];
}

const resolved = (
  approval: ThreadApproval,
  response: ApprovalResponse,
): ThreadApproval => ({
  ...approval,
  ...readResponse(approval, response),
  resolvedAt: now(),
  resolvedBy: HUMAN_ID,
});

/**
 * An answer as the agent's side reports it. Porta alone knows what the human
 * chose here. So nobody else can put an answer down to them.
 */
function reported(
  approval: ThreadApproval,
  response: ApprovalResponse,
  given: ThreadApproval[],
): ThreadApproval {
  const { resolvedBy, ...answer } = resolved(approval, response);
  const isTheirs = given.some(
    (known) =>
      known.resolvedBy === resolvedBy &&
      known.status === answer.status &&
      known.resolution === answer.resolution,
  );
  return isTheirs ? { ...answer, resolvedBy } : answer;
}

const expired = ({
  resolution: _resolution,
  resolvedBy: _resolvedBy,
  ...approval
}: ThreadApproval): ThreadApproval => ({
  ...approval,
  status: "expired",
  resolvedAt: now(),
});

/**
 * Whether a run was over for the human since Porta lost it: they had stopped
 * it, or the agent has not gone on with it.
 */
function wasOver(run: Run, { lostAt, foundAt }: LiveRun): boolean {
  if (!lostAt) return false;
  // Whoever has stopped it since then waits to hear how that went.
  if (run.stopRequestedAt) return run.stopRequestedAt <= lostAt;
  return foundAt === undefined || performance.now() - foundAt < LOOK_UP_MS;
}

/**
 * How a run ended according to a look-up. When the look-up itself fails, that
 * says nothing about the run, so it does not count as failed.
 *
 * @param isFound The agent knows the turn, so an error of the agent is about it.
 */
function afterLookUp(
  state: ThreadState,
  run: Run,
  result: RunResult,
  isFound: boolean,
): RunResult {
  const { error } = result;
  if (error) {
    if (error.code === "agent_error" && isFound) return result;
    const failure = failedLookUp(state, run, error);
    return { ...result, status: "interrupted", error: failure };
  }
  if (result.status !== "interrupted") return result;
  if (run.stopRequestedAt) return { ...result, status: "canceled" };
  return { ...result, error: unknownOutcome(state, run) };
}

function failedLookUp(state: ThreadState, run: Run, error: RunError): RunError {
  const { code } = error;
  switch (code) {
    case "server_stopped":
    case "unfinished":
    case "stop_unconfirmed":
      return error;
    case "session_not_found": {
      const message = `Porta cannot find out how this turn ended, because the conversation does not exist any more. Check what ${nameOf(state, run)} did before you try again.`;
      return { code, message };
    }
    case "environment_offline":
      return notReached(state, run, code);
    default:
      return notReached(state, run, "connection_lost");
  }
}

/** Whether it goes on or has ended is open then, and also whether it stopped. */
function notReached(
  state: ThreadState,
  run: Run,
  code: "environment_offline" | "connection_lost",
): RunError {
  const name = nameOf(state, run);
  if (run.stopRequestedAt) return stopUnconfirmed(name);
  const message = `Porta could not ask ${name} how this turn ended. Check what it did before you try again.`;
  return { code, message };
}

function unknownOutcome(state: ThreadState, run: Run): RunError {
  const name = nameOf(state, run);
  return run.nativeTurnId
    ? {
        code: "unfinished",
        message: `${name} did not finish this turn. Check what it did before you try again.`,
      }
    : {
        code: "server_stopped",
        message: `Porta lost track of this turn while ${name} was starting. ${name} may have received the message.`,
      };
}

/** The longer a run takes, the less often: each time adds to the file. */
const isUsageDue = (
  { begunAt, usageSavedAt }: LiveRun,
  usageMs: number,
): boolean =>
  performance.now() - usageSavedAt >=
  Math.max(usageMs, (usageSavedAt - begunAt) / 4);

/** About four characters per token, for agents that report nothing. */
function estimateUsage(
  promptChars: number,
  answer: string,
): TokenUsage | undefined {
  const inputTokens = Math.ceil(promptChars / 4);
  const outputTokens = Math.ceil(answer.length / 4);
  const totalTokens = inputTokens + outputTokens;
  if (totalTokens === 0) return undefined;
  return { inputTokens, outputTokens, totalTokens, estimated: true };
}

function leftOutNotice(messages: number, images: number): string | undefined {
  const leftOut = [
    ...(messages > 0 ? [counted(messages, "older message")] : []),
    ...(images > 0 ? [counted(images, "older picture")] : []),
  ];
  return leftOut.length > 0
    ? `${leftOut.join(" and ")} did not fit into the request.`
    : undefined;
}

/** The same notice can come in twice, when a run was looked up. */
const joined = (...notices: (string | undefined)[]): string =>
  notices.reduce<string>(
    (all, next = "") => (all.includes(next) ? all : `${all} ${next}`.trim()),
    "",
  );

// ── Small things ──

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);
const sum = (values: number[]): number =>
  values.reduce((total, value) => total + value, 0);
const counted = (count: number, what: string) =>
  `${count} ${what}${count === 1 ? "" : "s"}`;

/** Whoever asked for a change has to know when it is not on disk. */
export function saved<T>(write: () => T): T {
  try {
    return write();
  } catch (err) {
    const reason = `Porta could not save this change. ${messageOf(err)}`;
    throw new HubError(503, "not_saved", reason);
  }
}

const firstLine = (text: string) => text.trim().split("\n")[0].slice(0, 80);

/** One line around the first match, which has to exist. */
function around(text: string, lowerCaseMatch: string): string {
  const at = text.toLowerCase().indexOf(lowerCaseMatch);
  const start = Math.max(0, at - 60);
  const end = at + lowerCaseMatch.length + 100;
  const line = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${line}${end < text.length ? "…" : ""}`;
}
