/**
 * Follows the steps of a conversation while they appear.
 *
 * The Language Server does not announce changes, so this polls in two states:
 *   IDLE   — No active agent run. A low-frequency heartbeat checks for
 *            externally-started or externally-completed updates.
 *   ACTIVE — Agent is running. 200ms serial polling for near-streaming UX.
 *
 * Activation triggers (IDLE → ACTIVE):
 *   - conversationSignals "activate" (REST: SendMessage / StartCascade / Revert)
 *   - Idle heartbeat detecting RUNNING status or new externally-added steps
 *   - Initial status detecting RUNNING
 *   - refresh()
 *
 * Deactivation (ACTIVE → IDLE):
 *   3 consecutive polls with no step-count growth + definitive terminal status.
 *
 * In both states, fewer steps than before mean an undo.
 */

import { messageTracker } from "../../message-tracker.js";
import { getStepCount } from "../../routing.js";
import { conversationSignals } from "../../signals.js";
import {
  INVALID_UTF8_REASON,
  OVERSIZED_REASON,
  findNextValidOffset,
  isRecoverableStepError,
  oversizedStepOffset,
  placeholderStep,
} from "../../step-recovery.js";
import { RUN_STATUS, fetchSteps, fetchTrajectory } from "./conversations.js";

const TIMING = {
  /** Active polling interval (ms). */
  activeMs: 200,
  /** Idle polling interval (ms) for externally-originated updates. */
  heartbeatMs: 1000,
  /**
   * Minimum time (ms) to stay ACTIVE after an activation signal.
   *
   * HACK: The LS may report CASCADE_RUN_STATUS_IDLE for a brief period
   * between receiving a user action (message, permission) and actually
   * starting execution. Without a "processing started" signal from the LS,
   * we use a time-based guard. 5s is conservative for a local LS; in
   * practice the transition takes <500ms.
   */
  minActiveMs: 5000,
};

export type StreamTiming = typeof TIMING;

/**
 * How many trailing steps to re-fetch on each ACTIVE poll.
 *
 * HACK: The LS provides no per-step change notification, so we brute-force
 * detect in-place status transitions (e.g. PENDING → WAITING after a
 * permission approval) by re-fetching a trailing window.
 * overlap=1 only catches the LAST step; 20 covers typical parallel
 * tool-call bursts (agents rarely have >10 concurrent tool steps).
 * If a status change falls outside this window, the frontend's
 * soft-refresh safety net will catch it on the next cycle.
 */
const ACTIVE_OVERLAP = 20;

/** Consecutive polls with no step-count growth before checking terminal status. */
const EMPTY_THRESHOLD = 3;

/** Terminal cascade run statuses — agent is definitively done. */
const TERMINAL_STATUSES = new Set([
  RUN_STATUS.IDLE,
  RUN_STATUS.ERROR,
  RUN_STATUS.UNLOADED,
]);

export interface StepListener {
  /** Called once. The count is 0 when the conversation could not be read. */
  onReady(stepCount: number): void;
  /** These native steps replace everything from `offset` on. */
  onSteps(offset: number, steps: unknown[]): void;
  /** No step before `offset` can be read any more, so none will change. */
  onHidden?(offset: number): void;
  /**
   * Called as soon as the state is known, and with every change. `runStatus` is
   * the native one, which also tells about an error.
   */
  onStatus(running: boolean, runStatus?: string): void;
}

export interface StepStream {
  /**
   * The listener has every step up to this offset. Fetches the others once, and
   * the last ones before it, which can have changed. Keeps the polling state.
   */
  sync(fromOffset: number): void;
  /** Reports every step again, and polls as if a message was just sent. */
  refresh(): void;
  stop(): void;
}

export function getActivePollFetchOffset(
  lastStepCount: number,
  minFetchOffset: number,
  withOverlap: boolean,
): number {
  const overlap = withOverlap ? ACTIVE_OVERLAP : 0;
  return Math.max(minFetchOffset, lastStepCount - overlap);
}

export function shouldActivateIdlePolling(
  lastStepCount: number,
  status?: string,
  totalStepCount?: number,
): boolean {
  return status === RUN_STATUS.RUNNING || (totalStepCount ?? 0) > lastStepCount;
}

export function buildRecoverableStepDelta(
  knownEndOffset: number,
  minFetchOffset: number,
  nextValidOffset: number,
  reason: string,
): {
  offset: number;
  steps: ReturnType<typeof placeholderStep>[];
  nextEndOffset: number;
  nextMinFetchOffset: number;
  grew: boolean;
} {
  const offset = Math.max(knownEndOffset, minFetchOffset);
  const placeholderCount = Math.max(0, nextValidOffset - offset);

  return {
    offset,
    steps: Array.from({ length: placeholderCount }, () =>
      placeholderStep(reason),
    ),
    nextEndOffset: Math.max(knownEndOffset, nextValidOffset),
    nextMinFetchOffset: Math.max(minFetchOffset, nextValidOffset),
    grew: nextValidOffset > knownEndOffset,
  };
}

interface FollowOptions {
  /** Starts every log line, such as "ws:1a2b3c4d". */
  label: string;
  /**
   * Whether a step waits for the human. An idle stream then looks at the steps
   * too, because an answer can change them without a trace in the count.
   */
  isWaiting?: () => boolean;
  /** Tests shorten these. */
  timing?: Partial<StreamTiming>;
}

export function followSteps(
  cascadeId: string,
  listener: StepListener,
  { label, isWaiting = () => false, timing }: FollowOptions,
): StepStream {
  const { activeMs, heartbeatMs, minActiveMs } = { ...TIMING, ...timing };
  /** Where the steps end that the listener has. */
  let lastStepCount = 0;
  /** How often the listener has said that itself. */
  let corrections = 0;
  /** What the listener was told last. */
  let isRunning: boolean | undefined;
  let runStatus: string | undefined;
  // Once a fetch proves some earlier offset is poison, never overlap before it again.
  let minFetchOffset = 0;
  let stopped = false;
  let pollState: "idle" | "active" = "idle";
  let pendingTimer: NodeJS.Timeout | undefined;
  let emptyCount = 0;
  let minActiveUntil = 0;

  const cancelTimer = () => {
    clearTimeout(pendingTimer);
    pendingTimer = undefined;
  };

  // ── State transitions ──

  const reportStatus = (running: boolean) => {
    if (stopped || running === isRunning) return;
    isRunning = running;
    listener.onStatus(running, runStatus);
  };

  const enterActive = (guard = true) => {
    if (stopped) return;
    // Always extend the guard period, even if already active
    // (e.g. permission approval while the agent is running).
    if (guard) minActiveUntil = Date.now() + minActiveMs;
    if (pollState === "active") return; // Already polling
    pollState = "active";
    emptyCount = 0;
    console.log(`[${label}] → ACTIVE`);
    reportStatus(true);
    cancelTimer();
    scheduleNext(0);
  };

  const enterIdle = () => {
    if (stopped) return;
    const wasActive = pollState === "active";
    pollState = "idle";
    emptyCount = 0;
    minActiveUntil = 0;
    cancelTimer();
    if (wasActive) {
      console.log(`[${label}] → IDLE`);
      reportStatus(false);
    }
    scheduleHeartbeat();
  };

  // ── Core: fetch & report ──

  const fetchState = async () => {
    const state = await fetchTrajectory(cascadeId);
    runStatus = state.status;
    return state;
  };

  /** Shows placeholders for the unseen steps before an offset that works. */
  const skipTo = (nextValidOffset: number, reason: string): boolean => {
    const delta = buildRecoverableStepDelta(
      lastStepCount,
      minFetchOffset,
      nextValidOffset,
      reason,
    );
    minFetchOffset = delta.nextMinFetchOffset;
    lastStepCount = delta.nextEndOffset;
    listener.onHidden?.(minFetchOffset);
    if (delta.steps.length > 0) listener.onSteps(delta.offset, delta.steps);
    return delta.grew;
  };

  /**
   * Fetch steps and report them.
   *
   * @param withOverlap  Re-fetch the last steps to capture in-place
   *   streaming updates. The LS writes PLANNER_RESPONSE content without
   *   incrementing the step count, so overlap is the only way to see
   *   partial text during generation.
   * @param until  Goes on to this step, however many responses it takes.
   * @returns Whether the step COUNT grew (for deactivation logic).
   *   Overlap-only updates (same count, new text) return false.
   */
  const fetchAndReport = async (
    withOverlap: boolean,
    until = lastStepCount,
  ): Promise<boolean> => {
    if (stopped) return false;
    const asked = corrections;
    /** The answer does not fit any more when the listener is elsewhere now. */
    const isOutdated = () => stopped || asked !== corrections;
    const fetchOffset = getActivePollFetchOffset(
      lastStepCount,
      minFetchOffset,
      withOverlap,
    );
    const steps: unknown[] = [];
    let newEnd = fetchOffset;
    try {
      // One response holds only as many steps as fit into 4 MB. Large ones,
      // such as pictures, can take several to get past those that are known.
      do {
        const page = await fetchSteps(cascadeId, newEnd);
        if (page.length === 0) break;
        steps.push(...page);
        newEnd += page.length;
      } while (!isOutdated() && newEnd < until);
      if (isOutdated() || steps.length === 0) return false;

      const grew = newEnd > lastStepCount;
      listener.onSteps(
        fetchOffset,
        messageTracker.annotateSteps(cascadeId, fetchOffset, steps),
      );
      lastStepCount = newEnd;
      return grew;
    } catch (err) {
      if (isOutdated()) return false;
      const oversized = oversizedStepOffset(err);
      if (oversized >= 0) return skipTo(oversized + 1, OVERSIZED_REASON);
      if (!isRecoverableStepError(err)) return false;

      const { count } = await getStepCount(cascadeId, undefined, true);
      if (count <= newEnd) return false; // It is gone, or away.
      // Known steps after the broken one can still change.
      const nextValid = await findNextValidOffset(cascadeId, newEnd + 1, count);
      return !isOutdated() && skipTo(nextValid, INVALID_UTF8_REASON);
    }
  };

  /** Reports the last steps that an undo has left. They replace all others. */
  const followUndo = async (numTotalSteps = 0): Promise<void> => {
    if (numTotalSteps === 0 || numTotalSteps >= lastStepCount) return;
    // One less, so that the stream goes on looking for it if this fails.
    lastStepCount = numTotalSteps - 1;
    minFetchOffset = 0; // The poison can be gone as well.
    await fetchAndReport(true, numTotalSteps);
  };

  /** Is the conversation definitively stopped, and every step reported? */
  const isDefinitelyDone = async (): Promise<boolean> => {
    try {
      const { status = "", numTotalSteps = 0 } = await fetchState();
      await followUndo(numTotalSteps);
      const isTerminal = TERMINAL_STATUSES.has(status);
      // The last words can have come since the look before. And new steps can
      // miss when the known ones before them fill a response. The known ones
      // come along, because others can be in their place now.
      if (
        (isTerminal || numTotalSteps > lastStepCount) &&
        (await fetchAndReport(true, numTotalSteps))
      )
        return false;
      return isTerminal;
    } catch {
      return false; // RPC failure — stay active to be safe
    }
  };

  // ── Polling loop ──

  const scheduleNext = (delay: number) => {
    if (stopped) return;
    pendingTimer = setTimeout(async () => {
      pendingTimer = undefined;
      if (stopped || pollState !== "active") return;

      const grew = await fetchAndReport(true);

      if (grew) {
        emptyCount = 0;
      } else {
        emptyCount++;
      }

      if (emptyCount >= EMPTY_THRESHOLD) {
        // Guard period: don't deactivate too early after an activation
        // signal. The LS may be slow to transition from IDLE to RUNNING.
        if ((await isDefinitelyDone()) && Date.now() >= minActiveUntil) {
          enterIdle();
          return;
        }
        emptyCount = 0; // Not done — reset (e.g. "Thinking" phase)
      }

      if (pollState === "active") scheduleNext(activeMs);
    }, delay);
    pendingTimer.unref();
  };

  const scheduleHeartbeat = () => {
    if (stopped || pollState !== "idle" || pendingTimer !== undefined) return;
    pendingTimer = setTimeout(async () => {
      pendingTimer = undefined;
      if (stopped || pollState !== "idle") return;

      try {
        const { status, numTotalSteps } = await fetchState();
        await followUndo(numTotalSteps);
        if (shouldActivateIdlePolling(lastStepCount, status, numTotalSteps)) {
          // Heartbeat only observes already-visible server state, so it
          // doesn't need the post-activation grace period used for REST
          // signals while the LS is still spinning up.
          enterActive(false);
          return;
        }
        if (stopped || pollState !== "idle") return;
        reportStatus(false);
        if (isWaiting()) await fetchAndReport(true);
      } catch {
        // LS unreachable — stay idle and retry later.
      }
      scheduleHeartbeat();
    }, heartbeatMs);
    pendingTimer.unref();
  };

  // ── Lifecycle ──

  const onActivate = (id: string) => {
    if (id === cascadeId) enterActive();
  };
  conversationSignals.on("activate", onActivate);

  const start = async () => {
    const trajectory = await fetchState().catch(() => undefined);
    if (stopped) return;
    const { numTotalSteps = 0, status = "" } = trajectory ?? {};
    if (trajectory) {
      // A listener that was faster has said how much it has.
      if (corrections === 0) lastStepCount = numTotalSteps;
      console.log(
        `[${label}] ready stepCount=${numTotalSteps} status=${status}`,
      );
    }
    listener.onReady(numTotalSteps);
    if (status === RUN_STATUS.RUNNING) {
      enterActive();
    } else if (pollState === "idle") {
      // Activated in the meantime, the stream already waits for the agent.
      if (trajectory) reportStatus(false);
      enterIdle();
    }
  };
  void start();

  return {
    sync(fromOffset) {
      corrections++;
      lastStepCount = Math.max(0, fromOffset);
      // Placeholders after it are missing as well.
      minFetchOffset = Math.min(minFetchOffset, lastStepCount);
      void fetchAndReport(true);
    },
    refresh() {
      corrections++;
      lastStepCount = 0;
      minFetchOffset = 0;
      enterActive();
    },
    stop() {
      stopped = true;
      cancelTimer();
      conversationSignals.off("activate", onActivate);
    },
  };
}
