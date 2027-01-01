/**
 * Rules for agents that answer each other without being asked by the human.
 *
 * A discussion only runs while the human has it switched on. Usually an agent
 * has to be asked by another one, and the discussion ends at the limit the
 * human set. In an open discussion, each agent is also offered a turn when it
 * has not read the newest message. It joins in or passes, and so the discussion
 * rests as soon as everybody has read that. With competition or a minimum,
 * listeners first say how much they want to speak. The highest qualifying
 * number goes first. Agents may also take turns in join order. A goal
 * adds a checkpoint when that policy would rest, plus an independent
 * verification. Its limits never reset on a new message. A time limit
 * runs continuously, even during pauses.
 *
 * The functions here work out what comes next. Starting and stopping runs is up
 * to the hub.
 */

import { randomUUID } from "node:crypto";
import { driverOf } from "../access-options.js";
import type {
  Discussion,
  DiscussionEndReason,
  DiscussionRequest,
  DiscussionSettings,
  Message,
  Participant,
  Run,
  TokenUsage,
} from "../contract/index.js";
import { conflict, invalid } from "./errors.js";
import { volunteerRound } from "./floor.js";
import { afterGoalTurn, newGoal } from "./goal.js";
import { recordQuota, substitute, type Connected } from "./quota.js";
import {
  goalTasks,
  goalWorker,
  nextAssignment,
  outdatedAssignment,
  type Assignment,
  type Status,
} from "./goal-board.js";
import {
  conversation,
  hasHeldWork,
  highestBid,
  isUnsentOffer,
  listeners,
  MIN_CONFIDENCE,
  nextInRotation,
  quotaOf,
  volunteers,
} from "./listeners.js";
import { HUMAN_ID, isUnfinished, type ThreadState } from "./thread-state.js";

const MAX_TURNS = 50;
const MAX_MINUTES = 24 * 60;
/** How long a "Stop" can take to arrive. The run may end before it does. */
const LATE_STOP_MS = 60_000;

/** The discussion after the human's request. */
export function changeDiscussion(
  state: ThreadState,
  request: DiscussionRequest,
): Discussion {
  if (request.action === "start") return newDiscussion(state, request);

  const { discussion } = state;
  if (!discussion || discussion.status === "ended") {
    throw conflict("no_discussion", "No discussion is running.");
  }
  if (request.action === "change")
    return withSettings(state, discussion, request);
  const { note: _note, ...current } = discussion;
  switch (request.action) {
    case "pause":
      return { ...current, status: "paused" };
    case "newMessages":
      if (current.status !== "paused")
        throw conflict("no_discussion", "The discussion is not paused.");
      return keepMode(state, { ...current, status: "active" });
    case "resume":
    case "resumePrevious": {
      if (
        request.action === "resumePrevious" &&
        (current.status !== "active" || !hasHeldWork(current))
      )
        throw conflict("no_discussion", "There is no previous work to resume.");
      // An explicit resume can retry a provider that gave no reset time.
      const quota =
        current.quota &&
        Object.fromEntries(
          Object.entries(current.quota).filter(([, q]) => q.resetAt),
        );
      const active = {
        ...current,
        status: "active" as const,
        ...(quota && { quota }),
      };
      // A manual pause on the new conversation is independent of old work.
      if (request.action === "resume" || !current.restart) return active;
      const { restart, ...resumed } = active;
      return {
        ...resumed,
        waiting: [...current.restart.waiting, ...current.waiting],
        ...(restart?.offerId && (current.open || current.roundRobin)
          ? { resumeOfferId: restart.offerId }
          : {}),
      };
    }
    case "stop":
      return {
        ...current,
        status: "ended",
        endedAt: new Date().toISOString(),
        endReason: "stopped",
        waiting: [],
      };
  }
}

/** Checks what the human has set. */
function checked({
  open,
  roundRobin,
  autoGoals,
  goal,
  maxTurns,
  durationMinutes,
  tokenBudget,
  minConfidence,
}: DiscussionSettings): DiscussionSettings {
  if (open && roundRobin) throw invalid("Choose one way for agents to speak.");
  if (goal !== undefined) {
    goal = goal.trim();
    if (!goal || goal.length > 4_096)
      throw invalid("Enter a goal of up to 4096 characters.");
  }
  if (durationMinutes !== undefined) {
    if (!goal && maxTurns !== undefined)
      throw invalid("Choose a turn limit or a time limit, not both.");
    if (
      !Number.isInteger(durationMinutes) ||
      durationMinutes < 1 ||
      durationMinutes > MAX_MINUTES
    )
      throw invalid(`Choose between 1 and ${MAX_MINUTES} minutes.`);
  }
  if (
    (maxTurns === undefined && !goal && !durationMinutes) ||
    (maxTurns !== undefined &&
      (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > MAX_TURNS))
  ) {
    throw invalid(`Choose between 1 and ${MAX_TURNS} turns.`);
  }
  if (tokenBudget !== undefined && !(tokenBudget >= 1)) {
    throw invalid("A token budget must be more than zero.");
  }
  if (
    minConfidence !== undefined &&
    !(minConfidence >= 0 && minConfidence <= 1)
  )
    throw invalid("Choose a number from 0 to 1.");
  return {
    ...(open ? { open } : {}),
    ...(roundRobin ? { roundRobin } : {}),
    ...(autoGoals === false ? { autoGoals } : {}),
    ...(goal ? { goal } : {}),
    ...(durationMinutes !== undefined ? { durationMinutes } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(tokenBudget ? { tokenBudget: Math.floor(tokenBudget) } : {}),
    ...(minConfidence === undefined ? {} : { minConfidence }),
  };
}

/** A duration is the whole window, not more time on every settings change. */
function deadline(
  { durationMinutes }: DiscussionSettings,
  before?: Discussion,
) {
  if (!durationMinutes) return {};
  const start =
    before?.endsAt && before.durationMinutes
      ? Date.parse(before.endsAt) - before.durationMinutes * 60_000
      : Date.now();
  return { endsAt: new Date(start + durationMinutes * 60_000).toISOString() };
}

/** The timer wakes an idle thread, but scheduling must also check the clock. */
export function expiredDiscussion(
  discussion?: Discussion,
): Discussion | undefined {
  if (
    !discussion?.endsAt ||
    discussion.status === "ended" ||
    Date.parse(discussion.endsAt) > Date.now()
  )
    return undefined;
  return {
    ...discussion,
    status: "ended",
    endedAt: discussion.endsAt,
    endReason: "time_limit",
    waiting: [],
  };
}

function newDiscussion(
  state: ThreadState,
  request: DiscussionSettings,
): Discussion {
  const settings = checked(request);
  const team = state.agents().map(({ id }) => id);
  if (team.length < 2) throw invalid("A discussion needs two agents.");
  if (
    state.discussion &&
    state.discussion.status !== "ended" &&
    (state.discussion.goal || settings.goal)
  )
    throw invalid("Stop the current discussion before starting another goal.");
  const startedAt = new Date().toISOString();
  return {
    id: `d_${randomUUID()}`,
    ...settings,
    ...deadline(settings),
    status: "active",
    startedAt,
    turnsUsed: 0,
    tokensUsed: 0,
    ...(settings.goal ? { goalState: newGoal(team) } : {}),
    waiting: settings.goal || settings.roundRobin ? [] : openTurns(state),
  };
}

/** The same discussion with other settings. What was used so far still counts. */
function withSettings(
  state: ThreadState,
  discussion: Discussion,
  request: DiscussionSettings,
): Discussion {
  const {
    open: wasOpen,
    roundRobin: _roundRobin,
    autoGoals: _autoGoals,
    goal: previousGoal,
    goalState,
    maxTurns: _maxTurns,
    durationMinutes: _durationMinutes,
    endsAt: _endsAt,
    tokenBudget: _tokenBudget,
    minConfidence: _minConfidence,
    ...rest
  } = discussion;
  const settings = checked(request);
  const changedGoal = previousGoal !== settings.goal;
  const nextGoal =
    settings.goal &&
    (changedGoal ? newGoal(state.agents().map(({ id }) => id)) : goalState);
  const unfinished = state.unfinishedRuns();
  const atWork = unfinished.filter(
    ({ discussionId }) => discussionId === discussion.id,
  );
  // A turn counts when it begins, but in an open discussion once it has an answer.
  const begun = atWork.filter(({ bid }) => !bid).length;
  const turnsUsed =
    discussion.turnsUsed + (wasOpen ? begun : 0) - (settings.open ? begun : 0);
  let restart = discussion.restart;
  if (restart) {
    // Saving policy while at rest must not re-open an earlier ballot.
    if (
      discussion.status === "active" &&
      !unfinished.length &&
      !discussion.waiting.length
    )
      restart = { ...restart, through: state.seq };
    if (changedGoal)
      restart = {
        ...restart,
        goal: !!settings.goal,
        ...(previousGoal ? { waiting: [], offerId: undefined } : {}),
      };
  }
  const next = {
    ...rest,
    ...settings,
    ...deadline(settings, discussion),
    ...(restart && { restart }),
    ...(nextGoal ? { goalState: nextGoal } : {}),
    // Adding a goal does not discard questions people are already waiting
    // for. A replacement goal, however, must not inherit the old one's work.
    waiting:
      (changedGoal && previousGoal) || settings.roundRobin
        ? []
        : discussion.waiting,
    turnsUsed,
  };
  const over = expiredDiscussion(next);
  if (over) return over;
  // Whoever is at work may finish.
  return atWork.length > 0 ? next : endedAtLimit(next);
}

/** Turns to begin with: what was left over, or whom the last message asked. */
function openTurns(state: ThreadState): Discussion["waiting"] {
  const active = new Set(state.agents().map((agent) => agent.id));
  const isOpen = (turn: Discussion["waiting"][number]) =>
    active.has(turn.participantId) && !hasAnswered(state, turn);
  const leftOver = (state.discussion?.waiting ?? []).filter(isOpen);
  if (leftOver.length > 0) return leftOver;

  const last = state.messages.at(-1);
  if (!last || !active.has(last.authorId) || last.status !== "complete")
    return [];
  return last.to
    .filter((id) => last.audience.includes(id))
    .map((participantId) => ({ participantId, messageId: last.id }))
    .filter(isOpen);
}

/** The human may have asked the agent themselves, or it had nothing to add. */
const hasAnswered = (
  state: ThreadState,
  { participantId, messageId }: Discussion["waiting"][number],
): boolean =>
  state.runsOf(participantId).some(
    ({ status, triggerId, messageIds, bid }) =>
      status === "completed" &&
      !bid &&
      // What it has read before a turn is not in there again.
      [triggerId, ...messageIds].includes(messageId),
  ) && !state.unreadBy(participantId).some(({ id }) => id === messageId);

export interface NextTurn {
  turns: Discussion["waiting"];
  duringGoal?: string;
  takeoverOf?: string;
  assignment?: Assignment;
  goalStep?: Run["goalStep"];
  /** Ask for a number rather than an answer. */
  bid?: boolean;
  /** Nobody asked the agent. */
  optional?: boolean;
  /** The discussion once this turn has begun. */
  discussion: Discussion;
}

/** Released workers keep their session, but no longer own the conversation. */
export function nextTurn(
  state: ThreadState,
  working: Run[] = [],
  connected: Connected = () => true,
  discussion = state.discussion,
): NextTurn | undefined {
  if (discussion?.status !== "active") return undefined;
  // A number is not a turn. The limit may have changed since we asked
  // for it, including while the discussion was paused.
  if (expiredDiscussion(discussion)) return undefined;
  const { messages, runs } = conversation(discussion, state.messages, [
    ...state.runs.values(),
  ]);
  if (discussion.restart && !messages.length) return;
  const busy = new Set(working.map((r) => r.participantId));
  // Open turns are charged on publication. Reserve space for unfinished
  // replies so overlapping work cannot overshoot a turn limit.
  const reserved = discussion.open
    ? working.filter((r) => r.discussionId === discussion.id && !r.bid).length
    : 0;
  const limit = limitReached({
    ...discussion,
    turnsUsed: discussion.turnsUsed + reserved,
  });
  if (
    limit === "turn_limit" ||
    (limit &&
      (discussion.endsAt ||
        discussion.goal ||
        !discussion.open ||
        discussion.waiting.length))
  )
    return undefined;
  const goal = discussion.restart?.goal ? undefined : discussion.goalState;
  // "Please verify" addressed to the designated verifier is one handoff.
  const forCheck = (t: Discussion["waiting"][number]) =>
    goal?.checking &&
    goal.checkpoint?.messageId === t.messageId &&
    goal.checkpoint.participantId === t.participantId;
  const available = discussion.waiting.filter((t) => {
    if (busy.has(t.participantId) || forCheck(t)) return false;
    // A named handoff can run alongside unrelated goal work, but not
    // ahead of the remaining speakers in its own Volunteers round.
    const source = state.message(t.messageId)?.runId;
    const round = source && volunteerRound(state.runs.get(source));
    return !round || !working.some((r) => volunteerRound(r) === round);
  });
  const asked =
    (goal && available.find((t) => !quotaOf(discussion, t.participantId))) ??
    available[0];
  const team = state
    .agents()
    .filter(({ id }) => !goal || goal.team.includes(id));
  const driver = driverOf(team);
  const start = (
    turn: Discussion["waiting"][number],
    remaining: Discussion["waiting"],
  ): NextTurn => ({
    turns: [turn],
    discussion: {
      ...discussion,
      waiting: remaining,
      turnsUsed: discussion.turnsUsed + (discussion.open ? 0 : 1),
    },
  });
  const tasks = goal ? goalTasks(state, discussion) : [];
  if (goal) {
    // Answer a new human question as a conversation, not as extra context
    // for the next task. A live correction stays with its original worker.
    const answer = answerDuringGoal(state, discussion, team, busy);
    if (answer) return { ...answer, duringGoal: goal.messageId };
    // A handoff outside the goal need not wait for unrelated sessions,
    // and must not replace the planned checkpoint or the independent check.
    if (asked && goal.messageId && !quotaOf(discussion, asked.participantId)) {
      const message = state.message(asked.messageId);
      const source = message?.runId && state.runs.get(message.runId);
      const fromChat =
        source &&
        !source.goalMessageId &&
        source.id !== goal.auto?.runId &&
        message.seq > (state.message(goal.messageId)?.seq ?? Infinity);
      if (working.length || tasks.length || goal.checking || fromChat)
        return {
          ...start(
            asked,
            discussion.waiting.filter((t) => t !== asked),
          ),
          duringGoal: goal.messageId,
        };
    }
    // Only disjoint task branches can advance the goal in parallel.
    if (
      working.length &&
      (discussion.tokenBudget ||
        working.some((r) => !goalWorker(r, discussion)))
    )
      return;
    const assignment = nextAssignment(
      state,
      discussion,
      working,
      tasks,
      connected,
    );
    if (assignment && typeof assignment !== "string") {
      const { participantId, messageId, role } = assignment;
      return {
        ...start({ participantId, messageId }, discussion.waiting),
        assignment,
        takeoverOf: assignment.takeoverOf,
        goalStep: role === "driver" ? "progress" : "verify",
      };
    }
    if (working.length) return;
    if (assignment)
      return {
        turns: [],
        discussion: { ...discussion, status: "paused", note: assignment },
      };
  }
  // Goal checks never compete with speakers. With an assignment, only the
  // Driver works on the goal, even when another agent joined first.
  const checkpoint = (): NextTurn | undefined => {
    if (!goal) return undefined;
    const turn = goal.checkpoint;
    if (!turn) return undefined;
    const owner = !goal.checking && driver;
    const assigned = substitute(
      state,
      discussion,
      owner ? owner.id : turn.participantId,
      turn.messageId,
      goal.checking,
      connected,
    );
    if (typeof assigned === "string")
      return {
        turns: [],
        discussion: { ...discussion, status: "paused", note: assigned },
      };
    const checkpoint = { ...turn, participantId: assigned.participantId };
    const next = start(
      checkpoint,
      discussion.waiting.filter((t) => !forCheck(t)),
    );
    if (assigned.takeoverOf)
      next.discussion.goalState = { ...goal, checkpoint };
    return {
      ...next,
      takeoverOf: assigned.takeoverOf,
      goalStep: goal.checking ? "verify" : "progress",
    };
  };
  if (
    goal &&
    (goal.checking ||
      discussion.roundRobin ||
      (goal.checkpoint && quotaOf(discussion, goal.checkpoint.participantId)))
  )
    return checkpoint();
  if (asked && quotaOf(discussion, asked.participantId))
    return {
      turns: [],
      discussion: {
        ...discussion,
        status: "paused",
        note: "The requested agent reached its quota.",
      },
    };
  if (
    asked &&
    (!discussion.roundRobin || driver || state.message(asked.messageId)?.taskId)
  )
    return start(
      asked,
      discussion.waiting.filter((t) => t !== asked),
    );
  const last = messages.at(-1);
  // Never recycle a conversation's question, losing bid or reply as a goal
  // prompt. If nobody else was addressed, return to the goal checkpoint.
  if (
    goal &&
    (driver ||
      tasks.length ||
      (last?.toAnybody && last.id !== goal.messageId) ||
      (last?.runId && state.runs.get(last.runId)?.duringGoal))
  )
    return checkpoint();
  if (!discussion.open && !discussion.roundRobin) return checkpoint();
  const eligible = volunteers(
    discussion,
    team,
    messages,
    runs,
    state.hasAssignments(),
  );
  const agents = eligible.filter(({ id }) => !busy.has(id));
  if (
    !eligible.length &&
    driver &&
    messages.at(-1)?.toAnybody &&
    quotaOf(discussion, driver.id)
  )
    return {
      turns: [],
      discussion: {
        ...discussion,
        status: "paused",
        note:
          driver.name +
          " reached its quota. Change the assignment or wait for quota to reset.",
      },
    };
  if (
    !eligible.length &&
    team.length &&
    team.every((p) => quotaOf(discussion, p.id))
  )
    return {
      turns: [],
      discussion: {
        ...discussion,
        status: "paused",
        note: "The team reached its quota.",
      },
    };
  if (discussion.roundRobin) {
    const turn = nextInRotation(eligible, messages, runs, busy);
    return turn && { ...start(turn, []), optional: true };
  }
  return (
    openSpeaker(discussion, agents, messages, runs, !!driver, !!limit) ??
    checkpoint()
  );
}

const lastHuman = (state: ThreadState) =>
  state.messages.filter(({ authorId }) => authorId === HUMAN_ID).at(-1);

/** Keep bids tied to the question even if a background worker posts meanwhile. */
function answerDuringGoal(
  state: ThreadState,
  discussion: Discussion,
  team: Participant[],
  busy: Set<string>,
): NextTurn | undefined {
  const goal = discussion.goalState;
  if (!discussion.open || !goal?.messageId) return;
  const question = lastHuman(state);
  if (
    !question?.toAnybody ||
    question.id === goal.messageId ||
    question.id === goal.auto?.requestId ||
    question.taskId ||
    question.liveFor?.length
  )
    return;
  const runs = [...state.runs.values()];
  // Wait for the whole round. Do not offer a second reply to another agent
  // when a speaker gives up the floor, passes, or is stopped.
  if (
    runs.some(
      (r) =>
        r.triggerId === question.id &&
        (isUnfinished(r) || (!r.bid && !isUnsentOffer(r))),
    )
  )
    return;
  const messages = [question];
  const agents = volunteers(
    discussion,
    team,
    messages,
    runs,
    state.hasAssignments(),
  ).filter(({ id }) => !busy.has(id) && question.audience.includes(id));
  if (!agents.length) return;
  return openSpeaker(discussion, agents, messages, runs, !!driverOf(team));
}

function openSpeaker(
  discussion: Discussion,
  agents: Participant[],
  messages: Message[],
  runs: Run[],
  assigned: boolean,
  atLimit = false,
): NextTurn | undefined {
  const speaker = highestBid(agents, messages, runs, discussion);
  // Else the numbers could use up the whole budget, and nobody would speak.
  if (atLimit && !speaker) return undefined;
  const turns = speaker ? [speaker] : listeners(agents, messages, runs);
  if (turns.length === 0) return;
  // Within an assignment there is nobody to choose between.
  if (!speaker && turns.length === 1 && (assigned || messages.at(-1)?.taskId))
    return { turns, optional: true, discussion };
  // Only an explicit zero lets a lone listener skip the minimum. A winner
  // has already given its number and a direct question needs no bid.
  const minimum = discussion.minConfidence ?? MIN_CONFIDENCE;
  const bid = !speaker && (turns.length > 1 || minimum > 0);
  return { turns, bid, optional: true, discussion };
}

/**
 * What the human last asked whoever has something to say, until somebody has
 * answered. An agent that was at work by then can have said something since,
 * but the next turn is still about the question. An agent that has already had
 * a turn with it is not asked again.
 */
export function openQuestion(
  state: ThreadState,
  participantId: string,
): Message | undefined {
  const last = lastHuman(state);
  if (!last?.toAnybody || !last.audience.includes(participantId))
    return undefined;
  const isAnswered = [...state.runs.values()].some(
    ({ triggerId, replyId, status }) =>
      triggerId === last.id && replyId && status === "completed",
  );
  return isAnswered || hasAnswered(state, { participantId, messageId: last.id })
    ? undefined
    : last;
}

/** The discussion after the human wrote something, if that changes it. */
export function discussionAfterQuestion(
  state: ThreadState,
  replacesTurn: boolean,
): Discussion | undefined {
  const { discussion } = state;
  if (!discussion || discussion.status === "ended") return;
  const { resumeOfferId, restart, ...rest } = discussion;
  // An idle restart only needs a barrier until the first new post. Keep
  // it while a late reply could still bring a handoff from before startup.
  const release =
    restart &&
    !hasHeldWork(discussion) &&
    ![...state.runs.values()].some(
      (r) =>
        (r.startedSeq ?? Infinity) <= restart.through &&
        (isUnfinished(r) || state.canLookUp(r)),
    );
  const current = release
    ? rest
    : resumeOfferId
      ? { ...rest, restart }
      : discussion;
  const changed = current === discussion ? undefined : current;
  if (current.goal) return changed;
  if (!current.open) {
    // A discussion that began after that turn has not counted it.
    const turnsUsed = Math.max(0, current.turnsUsed - 1);
    return replacesTurn ? { ...current, turnsUsed } : changed;
  }
  if (current.endsAt) return changed;
  const { tokensEstimated: _tokensEstimated, ...reset } = current;
  return { ...reset, turnsUsed: 0, tokensUsed: 0 };
}

/**
 * Whether the human steps into the discussion when they stop this run. If it
 * has ended by then, they must have seen it at work in this discussion just now.
 */
export function stopConcerns(discussion: Discussion, run: Run): boolean {
  if (isUnfinished(run)) return true;
  const { automatic, discussionId, finishedAt = "" } = run;
  const isItsOwn = automatic
    ? discussionId === discussion.id
    : finishedAt >= discussion.startedAt;
  return isItsOwn && Date.now() - Date.parse(finishedAt) < LATE_STOP_MS;
}

/** The discussion after an agent has left, if that changes it. */
export function discussionWithout(
  state: ThreadState,
  agentId: string,
): Discussion | undefined {
  const { discussion } = state;
  if (!discussion) return undefined;
  if (
    discussion.status !== "ended" &&
    discussion.goalState?.team.includes(agentId)
  ) {
    return {
      ...discussion,
      status: "ended",
      endedAt: new Date().toISOString(),
      endReason: "team_changed",
      waiting: [],
    };
  }
  const waiting = discussion.waiting.filter(
    ({ participantId }) => participantId !== agentId,
  );
  const held = discussion.restart?.waiting.filter(
    ({ participantId }) => participantId !== agentId,
  );
  const others = state.agents().filter(({ id }) => id !== agentId);
  // Else the next agent that the human invites would start to talk at once.
  if (others.length < 2 && discussion.status !== "ended") {
    return {
      ...discussion,
      waiting,
      status: "ended",
      endedAt: new Date().toISOString(),
      endReason: "too_few_agents",
    };
  }
  return waiting.length < discussion.waiting.length ||
    held?.length !== discussion.restart?.waiting.length
    ? {
        ...discussion,
        waiting,
        ...(discussion.restart && {
          restart: { ...discussion.restart, waiting: held! },
        }),
      }
    : undefined;
}

/** Keep the mode, not permission to run yesterday's queue. */
export function discussionAfterRestart(
  state: ThreadState,
): Discussion | undefined {
  const { discussion } = state;
  if (!discussion || discussion.status === "ended") return undefined;
  const over = expiredDiscussion(discussion);
  if (over) return over;
  const next = keepMode(state, discussion);
  const previous = discussion.restart;
  if (
    previous &&
    !state.unfinishedRuns().length &&
    !discussion.waiting.length &&
    (state.messages.at(-1)?.seq ?? 0) <= previous.through &&
    !discussion.resumeOfferId
  )
    return undefined;
  return next === discussion ? undefined : next;
}

/** Restart and "New messages only" use the same transition. */
function keepMode(state: ThreadState, discussion: Discussion): Discussion {
  const unfinished = state.unfinishedRuns();
  // Non-open policies charge when a turn is queued, including a rotation
  // offer the agent may pass on. Only direct questions need re-queuing.
  const unsent = unfinished.filter(
    ({ status, automatic, discussionId, bid }) =>
      status === "queued" &&
      automatic &&
      discussionId === discussion.id &&
      !bid,
  );
  const next: Discussion = {
    ...discussion,
    turnsUsed: discussion.turnsUsed - (discussion.open ? 0 : unsent.length),
    waiting: [
      ...unsent
        .filter(
          (run) =>
            !run.optional &&
            !run.goalStep &&
            !discussion.roundRobin &&
            (run.duringGoal ?? run.goalMessageId) ===
              discussion.goalState?.messageId,
        )
        .map(({ participantId, triggerId }) => ({
          participantId,
          messageId: triggerId,
        })),
      ...discussion.waiting,
    ],
  };
  // Older proxies marked their own restart pauses with this exact note.
  // Never convert a user pause, a blocked goal or a quota pause.
  if (
    discussion.status === "paused" &&
    discussion.note !== "Porta was restarted."
  )
    return unsent.length > 0 ? next : discussion;
  const { note: _note, resumeOfferId, restart, ...active } = next;
  let offerId = resumeOfferId ?? restart?.offerId;
  if (!offerId && !next.goal && (next.open || next.roundRobin)) {
    offerId = unfinished.find((r) => r.automatic && r.optional)?.triggerId;
    if (!offerId) {
      // A legacy restart pause may already have closed the queued offer.
      const pending = nextTurn(state, [], undefined, {
        ...next,
        status: "active",
      });
      if (pending?.optional) offerId = pending.turns[0]?.messageId;
    }
  }
  return {
    ...active,
    status: "active",
    waiting: [],
    restart: {
      through: state.seq,
      ...(next.goal && { goal: true }),
      waiting: [...(restart?.waiting ?? []), ...next.waiting],
      ...(offerId && { offerId }),
    },
  };
}

/**
 * The discussion with what a run has used since it was last saved. Undefined
 * when the run does not count there: the human asked for it, or it was started
 * in an earlier discussion.
 */
export function discussionAfterUsage(
  discussion: Discussion | undefined,
  before: Run,
  after: Run,
): Discussion | undefined {
  const isItsOwn = discussion && after.discussionId === discussion.id;
  if (!isItsOwn || discussion.status === "ended") return undefined;
  const tokens = Math.max(0, totalOf(after.usage) - totalOf(before.usage));
  return {
    ...discussion,
    tokensUsed: discussion.tokensUsed + tokens,
    ...(after.usage?.estimated ? { tokensEstimated: true } : {}),
  };
}

/** A conversation has priority over tasks, so a pair repeating the same
 * request must not keep a goal without a turn limit busy forever. */
function repeatedHandoff(
  state: ThreadState,
  run: Run,
  reply: Message,
  to: string,
) {
  if (!run.duringGoal) return false;
  for (let i = state.messages.length - 1; i >= 0; --i) {
    const earlier = state.messages[i];
    if (earlier.authorId === HUMAN_ID) break;
    if (
      earlier.authorId === run.participantId &&
      earlier.taskId === reply.taskId &&
      earlier.runId &&
      earlier.runId !== run.id &&
      state.runs.get(earlier.runId)?.duringGoal === run.duringGoal &&
      earlier.to.includes(to) &&
      earlier.text.trim() === reply.text.trim()
    )
      return true;
  }
  return false;
}

/** Later volunteers already read the mention in their slot. Stopping a
 * vote or an answer must not bring that agent back in the same round. */
function coveredByRound(state: ThreadState, run: Run, to: string) {
  const round = volunteerRound(run);
  if (!round) return false;
  const slot = state
    .runsOf(to)
    .filter((r) => r.roundId === round)
    .at(-1);
  return (
    !!slot &&
    (isUnfinished(slot) || slot.status === "canceled" || !!slot.stopRequestedAt)
  );
}

/**
 * The discussion after a run ended, or undefined when nothing changes.
 * `before` is the run as it was, `after` as it will be saved.
 */
export function discussionAfterRun(
  state: ThreadState,
  agent: Participant,
  before: Run,
  after: Run,
  reply: Message | undefined,
  goalStatus?: Status,
  pause?: string,
): Discussion | undefined {
  const { discussion } = state;
  if (!discussion || discussion.status === "ended") return undefined;

  const goal = discussion.goalState;
  // Changing a goal while an agent works must not let its old handoff
  // control the new goal. Still account for what the turn used.
  const stale =
    after.automatic &&
    (after.duringGoal ?? after.goalMessageId) !== goal?.messageId;
  // A Whoever speaker that started this goal can still ask a teammate,
  // but it has not been asked for a goal verdict yet.
  const planner = !after.goalMessageId && goal?.auto?.runId === after.id;
  // Only a correction intended for this worker supersedes its handoff.
  // An open remark deliberately left for later can be unrelated.
  const superseded = after.missedMessageIds?.some((id) => {
    const message = state.message(id);
    return (
      message?.to.includes(after.participantId) ||
      message?.liveFor?.includes(after.id)
    );
  });
  // The board already delivers submissions and change requests to the
  // assigned counterpart. Other questions on a task are ordinary handoffs.
  const task = goalWorker(after, discussion) && state.tasks.get(after.taskId!);
  const counterpart =
    task &&
    (after.role === "driver" && goalStatus === "ready"
      ? task.reviewerId
      : after.role === "reviewer" && goalStatus === "continue"
        ? task.driverId
        : undefined);
  const restart = discussion.restart;
  const recovered =
    restart &&
    (state.message(after.triggerId)?.seq ?? Infinity) <= restart.through;
  const restrictTeam = goal && (!restart?.goal || recovered);
  const asked =
    (!stale || planner) &&
    !superseded &&
    !pause &&
    (!discussion.roundRobin || !!reply?.taskId || !!driverOf(state.agents())) &&
    reply?.status === "complete"
      ? reply.to.filter(
          (id) =>
            id !== counterpart &&
            (!restrictTeam || goal.team.includes(id)) &&
            !coveredByRound(state, after, id) &&
            !repeatedHandoff(state, after, reply, id),
        )
      : [];
  const queue = recovered ? restart.waiting : discussion.waiting;
  const stillOpen = queue.filter(
    ({ participantId, messageId }) =>
      // A newer question replaces an older one to the same agent, and a
      // question the agent has just read along with others is answered, unless
      // it could only say how much it wants to speak.
      !asked.includes(participantId) &&
      !(
        after.nativeTurnId &&
        !after.bid &&
        participantId === after.participantId &&
        after.messageIds.includes(messageId)
      ),
  );
  const waiting = [
    ...stillOpen,
    ...asked.map((participantId) => ({ participantId, messageId: reply!.id })),
  ];
  const counted = discussionAfterUsage(discussion, before, after);
  // A run that was looked up later may have been counted before.
  const exhausted =
    after.status === "failed" &&
    after.error?.code === "quota_exhausted" &&
    !pause &&
    !before.finishedAt &&
    !after.stopRequestedAt &&
    (planner || (counted && !stale));
  const isNewAnswer =
    counted &&
    (reply !== undefined || (exhausted && !after.bid)) &&
    !before.replyId;
  const turnsUsed =
    discussion.turnsUsed + (discussion.open && isNewAnswer ? 1 : 0);
  if (recovered) {
    // A recovered result is still visible and charged. Its handoffs, goal
    // and errors belong to the old work, not to the new conversation.
    const offerId =
      reply?.status === "complete" &&
      !restart.goal &&
      (discussion.open || discussion.roundRobin) &&
      !state.message(after.triggerId)?.volunteers
        ? reply.id
        : restart.offerId;
    const saved = counted ?? discussion;
    return endedAtLimit({
      ...(exhausted ? recordQuota(saved, after) : saved),
      turnsUsed,
      restart: { ...restart, waiting, offerId },
    });
  }
  const next: Discussion = {
    ...(counted ?? discussion),
    waiting,
    turnsUsed,
    ...(!after.bid && discussion.resumeOfferId === after.triggerId
      ? { resumeOfferId: undefined }
      : {}),
  };
  // Non-open turns reserve a turn on dispatch. Parallel replies can also
  // exhaust a token budget before another worker records its result.
  const settle = (updated: Discussion) =>
    goal &&
    (!next.open || next.tokenBudget) &&
    state
      .unfinishedRuns()
      .some((r) => r.id !== after.id && r.discussionId === next.id)
      ? (expiredDiscussion(updated) ?? updated)
      : endedAtLimit(updated);
  if (exhausted) {
    const recorded = recordQuota(next, after);
    // A volunteer can be the first to work on an open goal. Recover its
    // work, not the checkpoint's nominal owner or the next highest bid.
    if (
      goal &&
      !after.duringGoal &&
      !after.bid &&
      !after.taskId &&
      !goal.checking &&
      after.role !== "reviewer"
    )
      recorded.goalState = {
        ...goal,
        checkpoint: {
          participantId: agent.id,
          messageId: planner ? goal.auto!.requestId : after.triggerId,
        },
      };
    if (!goal && !after.optional)
      return endedAtLimit({
        ...recorded,
        status: "paused",
        note: agent.name + " reached its quota.",
      });
    // Only normal scheduling may start the replacement. It checks the
    // current graph, reservations, budget, deadline and assignments again.
    return settle(recorded);
  }
  if (
    next.quota?.[agent.id] &&
    after.status === "completed" &&
    !after.bid &&
    !before.finishedAt
  ) {
    const { [agent.id]: _recovered, ...quota } = next.quota;
    next.quota = quota;
  }
  if (planner && !before.finishedAt && (after.status !== "completed" || pause))
    return endedAtLimit({
      ...next,
      status: "paused",
      note: pause ?? "The agent setting the goal did not finish.",
    });
  if (!counted) {
    const unchanged =
      next.quota === discussion.quota &&
      asked.length === 0 &&
      stillOpen.length === discussion.waiting.length;
    return unchanged ? undefined : next;
  }
  // Conversations still cost turns and tokens, but cannot certify a goal.
  if (stale || after.duringGoal || restart?.goal) return settle(next);
  // No turn was delivered. Return its reservation and select ready work again.
  if (
    after.status === "canceled" &&
    before.status === "queued" &&
    !after.nativeTurnId &&
    outdatedAssignment(state, after)
  )
    return { ...next, turnsUsed: next.turnsUsed - (next.open ? 0 : 1) };
  // There is no other writer to rotate to after stopping assigned goal work.
  if (
    goal &&
    after.role &&
    !after.bid &&
    after.status === "canceled" &&
    next.status === "active"
  )
    return settle({
      ...next,
      status: "paused",
      note: "You stopped a goal turn.",
    });
  if (
    goal &&
    next.open &&
    after.status === "canceled" &&
    goal.checkpoint?.participantId === agent.id
  ) {
    // Skip a stopped speaker instead of immediately calling it back when
    // everyone else passes. Never transfer a verification to the author.
    const participantId =
      goal.team[(goal.team.indexOf(agent.id) + 1) % goal.team.length];
    return endedAtLimit({
      ...next,
      goalState: {
        ...goal,
        checking: false,
        checkpoint: { ...goal.checkpoint, participantId },
      },
      waiting: waiting.filter((turn) => turn.participantId !== agent.id),
    });
  }
  if (
    goal &&
    !after.bid &&
    isUnfinished(before) &&
    goal.team.includes(agent.id)
  ) {
    const over = expiredDiscussion(next);
    if (over) return over;
    if (pause)
      return settle({
        ...next,
        status: "paused",
        note: pause,
      });
    const advanced = afterGoalTurn(
      state,
      next,
      agent,
      after,
      reply,
      goalStatus,
    );
    return advanced.status === "ended" ? advanced : settle(advanced);
  }
  // In an open discussion the others can go on, and so they can without an
  // agent that the human has removed. A run that was over before, or that the
  // human has stopped, has paused it once already.
  const isNeeded = !next.open && !agent.leftAt && isUnfinished(before);
  const last = settle(next);
  if (after.status !== "completed" && last.status === "active" && isNeeded) {
    return {
      ...last,
      status: "paused",
      note: `${agent.name} did not finish its turn.`,
    };
  }
  return last;
}

/** Only a turn-limited open discussion resets when the human writes. */
function endedAtLimit(discussion: Discussion): Discussion {
  const over = expiredDiscussion(discussion);
  if (over) return over;
  const endReason =
    discussion.open && !discussion.endsAt && !discussion.goal
      ? undefined
      : limitReached(discussion);
  return endReason
    ? {
        ...discussion,
        status: "ended",
        endedAt: new Date().toISOString(),
        endReason,
      }
    : discussion;
}

function limitReached({
  turnsUsed,
  maxTurns,
  tokensUsed,
  tokenBudget = Infinity,
}: Discussion): DiscussionEndReason | undefined {
  if (maxTurns !== undefined && turnsUsed >= maxTurns) return "turn_limit";
  return tokensUsed >= tokenBudget ? "token_budget" : undefined;
}

const totalOf = (usage: TokenUsage | undefined) => usage?.totalTokens ?? 0;
