/** A thread in memory: what its events add up to. */

import type {
  Artifact,
  Discussion,
  Message,
  Participant,
  Run,
  RunStatus,
  SessionRef,
  Thread,
  ThreadApproval,
  ThreadEvent,
  ThreadEventBody,
  ThreadSummary,
  WorkTask,
} from "../contract/index.js";

export const HUMAN_ID = "human";
const NONE: ReadonlySet<string> = new Set();

const UNFINISHED: ReadonlySet<RunStatus> = new Set([
  "queued",
  "running",
  "waiting",
]);

export const isUnfinished = (run: Run): boolean => UNFINISHED.has(run.status);

/** Porta could not find out how the run ended, and can ask again. */
export const isLost = ({
  status,
  error,
}: Pick<Run, "status" | "error">): boolean =>
  status === "interrupted" &&
  (error?.code === "connection_lost" ||
    error?.code === "environment_offline" ||
    error?.code === "stop_unconfirmed");

/** The agent did not have the session when Porta asked how the run ended. */
export const isGone = ({ status, error }: Run): boolean =>
  status === "interrupted" && error?.code === "session_not_found";

/** The prompt carries the run's own UUID, so the run can be found again. */
export const promptIdOf = (run: Run): string => run.id.slice("run_".length);

type ThreadHead = Extract<ThreadEventBody, { type: "thread.saved" }>["thread"];

export class ThreadState {
  seq = 0;
  head: ThreadHead | undefined;
  discussion: Discussion | undefined;
  readonly participants = new Map<string, Participant>();
  readonly tasks = new Map<string, WorkTask>();
  readonly createdTasks = new Map<string, string>();
  /** A new participant does not acquire the pre-invitation board through a run. */
  readonly taskSharedAt = new Map<string, number>();
  /** Earlier results cannot certify a rewritten or reopened task. */
  readonly taskScopeAt = new Map<string, number>();
  /** A change to the goal graph can supersede a final handoff just like new input. */
  goalWorkSeq = 0;
  readonly artifacts = new Map<string, Artifact>();
  /** Pins can originate outside the task, even before that task existed. */
  readonly pinnedAt = new Map<string, number>();
  lastTaskNumber = 0;
  /** In the shared order. */
  readonly messages: Message[] = [];
  readonly runs = new Map<string, Run>();
  readonly approvals = new Map<string, ThreadApproval>();
  private readonly messagePositions = new Map<string, number>();
  private readonly clientMessages = new Map<string, string>();
  /** Agents that have left once and come back. */
  private readonly returned = new Set<string>();
  private lastActivityAt = "";

  /** When something was last said or done. Opening a session does not count. */
  get updatedAt(): string {
    return this.lastActivityAt || (this.head?.createdAt ?? "");
  }

  apply(event: ThreadEvent): void {
    this.seq = event.seq;
    switch (event.type) {
      case "thread.saved":
        this.head = event.thread;
        return;
      case "task.saved":
        this.trackScope(event.task, event.seq);
        if (
          event.task.goalMessageId &&
          event.task.goalMessageId === this.discussion?.goalState?.messageId
        )
          this.goalWorkSeq = event.seq;
        if (event.clientTaskId)
          this.createdTasks.set(event.clientTaskId, event.task.id);
        if (this.tasks.get(event.task.id)?.title !== event.task.title)
          this.taskSharedAt.set(event.task.id, event.seq);
        if (!this.tasks.has(event.task.id)) this.lastTaskNumber++;
        this.tasks.set(event.task.id, event.task);
        this.noteActivity(event.at);
        return;
      case "task.removed":
        if (
          this.discussion?.goalState?.messageId &&
          this.tasks.get(event.id)?.goalMessageId ===
            this.discussion.goalState.messageId
        )
          this.goalWorkSeq = event.seq;
        this.taskSharedAt.delete(event.id);
        this.taskScopeAt.delete(event.id);
        this.tasks.delete(event.id);
        this.noteActivity(event.at);
        return;
      case "artifact.saved":
        this.pinnedAt.set(event.artifact.id, event.seq);
        this.artifacts.set(event.artifact.id, event.artifact);
        this.noteActivity(event.at);
        return;
      case "artifact.removed":
        this.pinnedAt.delete(event.id);
        this.artifacts.delete(event.id);
        this.noteActivity(event.at);
        return;
      case "participant.saved": {
        const { id, leftAt } = event.participant;
        if (this.participants.get(id)?.leftAt && !leftAt) this.returned.add(id);
        this.participants.set(id, event.participant);
        return;
      }
      case "message.saved":
        this.saveMessage(event.message);
        this.noteActivity(event.message.createdAt);
        return;
      case "messages.shared":
        for (const id of event.messageIds) {
          const message = this.message(id);
          if (message && !message.audience.includes(event.participantId)) {
            this.saveMessage({
              ...message,
              audience: [...message.audience, event.participantId],
            });
          }
        }
        return;
      case "run.saved":
        this.saveRun(event.run);
        this.noteActivity(event.run.finishedAt ?? event.run.createdAt);
        return;
      case "approval.saved":
        this.approvals.set(event.approval.id, event.approval);
        return;
      case "discussion.saved": {
        const { discussion } = event;
        const goal = discussion.goalState;
        if (goal?.auto && this.discussion?.goal !== discussion.goal)
          this.goalWorkSeq = event.seq;
        // v1.0.0 used the ordinary question queue for a rotating handoff.
        // Keep that handoff (including an outstanding check) on reload.
        this.discussion =
          goal && !goal.checkpoint && discussion.waiting[0]
            ? {
                ...discussion,
                roundRobin: true,
                goalState: { ...goal, checkpoint: discussion.waiting[0] },
                waiting: [],
              }
            : discussion;
        return;
      }
    }
  }

  /** Notes the place in the shared order of a new message, or of a new text. */
  placed(message: Message, seq: number): Message {
    const known = this.message(message.id);
    if (!known) return { ...message, seq };
    const changedSeq = known.text === message.text ? known.changedSeq : seq;
    return changedSeq ? { ...message, changedSeq } : message;
  }

  private noteActivity(at: string): void {
    if (at > this.lastActivityAt) this.lastActivityAt = at;
  }

  message(id: string): Message | undefined {
    const position = this.messagePositions.get(id);
    return position === undefined ? undefined : this.messages[position];
  }

  /** The message that a client sent with this ID. */
  messageFor(clientMessageId: string): Message | undefined {
    return this.message(this.clientMessages.get(clientMessageId) ?? "");
  }

  hasReturned(participantId: string): boolean {
    return this.returned.has(participantId);
  }

  /** Refers to a message in a prompt. Counts from 1 and never changes. */
  messageNumber(id: string): number {
    return (this.messagePositions.get(id) ?? -1) + 1;
  }

  /** Agents that take part now, in the order they joined. */
  agents(): Participant[] {
    return [...this.participants.values()].filter(
      (participant) => participant.kind === "agent" && !participant.leftAt,
    );
  }

  hasAssignments() {
    return [...this.tasks.values()].some(
      (t) => !t.done && (t.driverId || t.reviewerId),
    );
  }

  /** A refused steer can become a queued question after newer requests.
   * Keep their identities and restore the message order, also on replay. */
  private saveRun(run: Run): void {
    const isRequest = (r: Run) =>
      r.status === "queued" && !r.automatic && !r.bid && !r.retryOf;
    const insert =
      isRequest(run) &&
      !this.runs.has(run.id) &&
      run.triggerId !== this.messages.at(-1)?.id;
    this.runs.set(run.id, run);
    if (!insert) return;
    const position = this.messageNumber(run.triggerId);
    for (const later of this.runsOf(run.participantId)) {
      if (isRequest(later) && this.messageNumber(later.triggerId) > position) {
        this.runs.delete(later.id);
        this.runs.set(later.id, later);
      }
    }
  }

  unfinishedRuns(): Run[] {
    return [...this.runs.values()].filter(isUnfinished);
  }

  runsOf(participantId: string): Run[] {
    return [...this.runs.values()].filter(
      (run) => run.participantId === participantId,
    );
  }

  /** Whether Porta asks the agent of a lost run how it ended, once it can. */
  canLookUp(run: Run): boolean {
    const { leftAt } = this.participants.get(run.participantId)!;
    // An agent that has left may only hear that it has to stop.
    return isLost(run) && (!leftAt || !!run.stopRequestedAt);
  }

  /** One request has one approval, however often the agent repeats it. */
  approvalFor(runId: string, requestId: string): ThreadApproval | undefined {
    return [...this.approvals.values()].find(
      (approval) =>
        approval.runId === runId && approval.request.id === requestId,
    );
  }

  pendingApprovals(runId?: string): ThreadApproval[] {
    return [...this.approvals.values()].filter(
      (approval) =>
        approval.status === "pending" &&
        (runId === undefined || approval.runId === runId),
    );
  }

  /**
   * Messages an agent may see and does not know yet.
   *
   * @param beside Turns of the agent that its next run will not know.
   */
  unreadBy(
    participantId: string,
    beside: ReadonlySet<string> = NONE,
  ): Message[] {
    const missed = this.messagesIn(participantId, beside);
    // An unconfirmed live update may already be in the native session.
    const uncertain = new Set(
      this.runsOf(participantId).flatMap(
        (r) =>
          r.steers
            ?.filter((s) => s.status !== "accepted")
            .map((s) => s.messageId) ?? [],
      ),
    );
    const settled = new Set(
      this.runsOf(participantId)
        .filter(({ nativeTurnId = "" }) => !beside.has(nativeTurnId))
        // A question that was only stopped at first got its answer beside.
        .flatMap((run) =>
          run.messageIds.filter(
            (id) =>
              this.isSettled(run, id) && (run.nativeTurnId || !missed.has(id)),
          ),
        ),
    );
    return this.messages.filter(
      (message) =>
        !settled.has(message.id) &&
        !uncertain.has(message.id) &&
        (isOwnMessage(message, participantId)
          ? beside.has(this.turnOf(message))
          : message.audience.includes(participantId)),
    );
  }

  /** The turn in which an agent got or wrote a message of its own session. */
  private turnOf({ native, runId = "" }: Message): string {
    return native?.turnId ?? this.runs.get(runId)?.nativeTurnId ?? "";
  }

  /** IDs of the messages that an agent got or wrote in some of its turns. */
  messagesIn(participantId: string, turns: ReadonlySet<string>): Set<string> {
    const own = this.messages.filter(
      (message) =>
        isOwnMessage(message, participantId) && turns.has(this.turnOf(message)),
    );
    const runs = this.runsOf(participantId).filter(({ nativeTurnId = "" }) =>
      turns.has(nativeTurnId),
    );
    return new Set([
      ...own.map(({ id }) => id),
      ...runs.flatMap(({ messageIds }) => messageIds),
    ]);
  }

  /** Whether a run's agent must not get one of the run's messages again. */
  private isSettled(run: Run, messageId: string): boolean {
    const message = this.message(messageId);
    if (!message) return false;
    if (run.nativeTurnId) return hasRead(run, message);
    // A question that still waits goes out with its own run. Otherwise the
    // human stopped it, or the agent may have received it. Only the human
    // decides whether it is asked again. What was only handed over with the
    // question can still be news.
    return (
      this.isAskedIn(run, message) &&
      (run.status === "queued" ||
        run.status === "canceled" ||
        (run.status === "interrupted" && !!run.startedAt))
    );
  }

  /**
   * Whether the human asked this in another run than the given one. Then it is
   * no request any more, until the human repeats the run it belongs to.
   */
  isAskedElsewhere(run: Run, message: Message): boolean {
    if (run.bid && run.roundId === message.id) return false;
    const first = this.firstRunWith(message, run);
    return (
      isQuestionTo(message, run.participantId) &&
      first !== undefined &&
      first.id !== this.firstTry(run).id
    );
  }

  /**
   * Whether the human asks this in the given run, or in one that it repeats. A
   * prompt from the agent's own session is only ever a reminder.
   */
  isAskedIn(run: Run, message: Message): boolean {
    return (
      isQuestionTo(message, run.participantId) &&
      !isOwnMessage(message, run.participantId) &&
      this.firstRunWith(message, run)?.id === this.firstTry(run).id
    );
  }

  /** The first run of the same agent that had a message. */
  private firstRunWith(
    { id }: Message,
    { participantId }: Run,
  ): Run | undefined {
    // A vote on speaking order does not consume the direct request.
    return this.runsOf(participantId).find(
      (r) => !(r.roundId && r.bid) && r.messageIds.includes(id),
    );
  }

  /** The run that a retry repeats in the end. */
  private firstTry(run: Run): Run {
    const earlier = run.retryOf && this.runs.get(run.retryOf);
    return earlier ? this.firstTry(earlier) : run;
  }

  thread(): Thread {
    if (!this.head) throw new Error("The thread has no first event.");
    return {
      ...this.head,
      updatedAt: this.updatedAt,
      participants: [...this.participants.values()],
      ...(this.discussion ? { discussion: this.discussion } : {}),
    };
  }

  summary(): ThreadSummary {
    const last = this.messages.at(-1);
    return {
      ...this.thread(),
      status:
        this.pendingApprovals().length > 0
          ? "waiting"
          : this.unfinishedRuns().length > 0
            ? "running"
            : "idle",
      sessions: this.agents().flatMap(sessionOf),
      ...(last
        ? {
            lastMessage: {
              authorId: last.authorId,
              preview: previewOf(last),
              createdAt: last.createdAt,
            },
          }
        : {}),
    };
  }

  private saveMessage(message: Message): void {
    const position = this.messagePositions.get(message.id);
    if (position === undefined) {
      this.messagePositions.set(message.id, this.messages.length);
      this.messages.push(message);
      if (message.clientMessageId) {
        this.clientMessages.set(message.clientMessageId, message.id);
      }
    } else {
      this.messages[position] = message;
    }
  }

  private trackScope(next: WorkTask, seq: number) {
    const previous = this.tasks.get(next.id);
    if (
      !previous ||
      (previous.done && !next.done) ||
      previous.title !== next.title ||
      previous.description !== next.description ||
      previous.parentId !== next.parentId ||
      JSON.stringify(previous.dependsOn) !== JSON.stringify(next.dependsOn) ||
      JSON.stringify(previous.paths) !== JSON.stringify(next.paths)
    )
      this.taskScopeAt.set(next.id, seq);
  }
}

function previewOf({ text, images = [], missingImages = 0 }: Message): string {
  const line = text.replace(/\s+/g, " ").trim().slice(0, 140);
  const pictures = images.length + missingImages;
  if (line || pictures === 0) return line;
  return pictures > 1 ? `${pictures} pictures` : "Picture";
}

const isQuestionTo = (message: Message, participantId: string): boolean =>
  message.authorId === HUMAN_ID && message.to.includes(participantId);

/** Whether an agent wrote a message, or has it in its own session. */
export const isOwnMessage = (
  message: Message,
  participantId: string,
): boolean =>
  message.authorId === participantId ||
  message.native?.participantId === participantId;

/** Whether an agent has a message in its session, or may be given it. */
export const mayRead = (message: Message, participantId: string): boolean =>
  isOwnMessage(message, participantId) ||
  message.audience.includes(participantId);

/**
 * Whether a turn was given a message as it is now. An answer that was cut off
 * can be completed after others have read its beginning. A turn that has not
 * started gets the message as it is by then.
 */
export const hasRead = (
  { messageIds, startedSeq = Infinity }: Run,
  { id, changedSeq = 0 }: Message,
): boolean => messageIds.includes(id) && changedSeq <= startedSeq;

export function sessionOf(participant: Participant): SessionRef[] {
  const agent = participant.agent;
  return agent?.nativeSessionId
    ? [
        {
          environmentId: agent.environmentId,
          adapterId: agent.adapterId,
          nativeSessionId: agent.nativeSessionId,
        },
      ]
    : [];
}

/** Native IDs repeat across machines, so the key names the machine as well. */
export function sessionKey(ref: SessionRef): string {
  return JSON.stringify([
    ref.environmentId,
    ref.adapterId,
    ref.nativeSessionId,
  ]);
}
