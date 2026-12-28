/** A device that was away learns this long what became of its message. */
const TTL_MS = 24 * 60 * 60 * 1000;
/** After this long, a message has become a step, or it never will. */
const ARRIVAL_MS = 60 * 1000;

/** A message whose step nobody has seen yet. */
interface PendingMessage {
  clientMessageId: string;
  sentAt: number;
  minStepOffset: number;
  /** Its step comes before this one. */
  endOffset: number;
}

interface ConfirmedMessage {
  clientMessageId: string;
  expiresAt: number;
}

interface ConversationMessageState {
  pending: PendingMessage[];
  confirmedByStepOffset: Map<number, ConfirmedMessage>;
}

function isTrackableUserStep(step: unknown): step is Record<string, unknown> {
  if (!step || typeof step !== "object") return false;
  const record = step as Record<string, unknown>;
  return (
    record.type === "CORTEX_STEP_TYPE_USER_INPUT" &&
    record._corrupted !== true
  );
}

function annotateStep(
  step: unknown,
  clientMessageId: string,
): Record<string, unknown> {
  const record = step as Record<string, unknown>;
  if (record.clientMessageId === clientMessageId) return record;
  return { ...record, clientMessageId };
}

export class ConversationMessageTracker {
  private readonly conversations = new Map<string, ConversationMessageState>();

  /** Call it before a message goes out, with the number of steps so far. */
  expectMessage(
    cascadeId: string,
    stepCount: number,
    now = Date.now(),
  ): void {
    const state = this.getState(cascadeId, false);
    if (!state) return;
    // The new step does not belong to an earlier message, even if nobody has
    // looked at the step of that one, or if it was taken back.
    for (const entry of state.pending) {
      if (now - entry.sentAt >= ARRIVAL_MS)
        entry.endOffset = Math.min(entry.endOffset, stepCount);
    }
    // After an undo, the new step can take the place of an earlier one.
    for (const stepOffset of state.confirmedByStepOffset.keys()) {
      if (stepOffset >= stepCount) state.confirmedByStepOffset.delete(stepOffset);
    }
  }

  /** Tells whether this message has gone out already. */
  hasMessage(
    cascadeId: string,
    clientMessageId: string,
    now = Date.now(),
  ): boolean {
    const state = this.getState(cascadeId, false);
    if (!state) return false;
    this.pruneState(state, now);
    return [...state.pending, ...state.confirmedByStepOffset.values()].some(
      (entry) => entry.clientMessageId === clientMessageId,
    );
  }

  /** Call it once for a message, after it has gone out. */
  trackPendingMessage(
    cascadeId: string,
    clientMessageId: string,
    minStepOffset: number,
    now = Date.now(),
  ): void {
    const state = this.getState(cascadeId, true);
    this.pruneState(state, now);
    state.pending.push({
      clientMessageId,
      sentAt: now,
      minStepOffset,
      endOffset: Infinity,
    });
  }

  annotateSteps(
    cascadeId: string,
    offset: number,
    steps: unknown[],
    now = Date.now(),
  ): unknown[] {
    const state = this.getState(cascadeId, false);
    if (!state || steps.length === 0) return steps;

    this.pruneState(state, now);
    if (state.pending.length === 0 && state.confirmedByStepOffset.size === 0) {
      this.conversations.delete(cascadeId);
      return steps;
    }

    let annotatedSteps = steps;

    const setAnnotatedStep = (index: number, clientMessageId: string) => {
      const current = annotatedSteps[index];
      if (!isTrackableUserStep(current)) return;
      const next = annotateStep(current, clientMessageId);
      if (next === current) return;
      if (annotatedSteps === steps) {
        annotatedSteps = steps.slice();
      }
      annotatedSteps[index] = next;
    };

    for (const [stepOffset, confirmed] of state.confirmedByStepOffset) {
      const index = stepOffset - offset;
      if (index < 0 || index >= steps.length) continue;
      setAnnotatedStep(index, confirmed.clientMessageId);
    }

    for (let index = 0; index < steps.length; index++) {
      const stepOffset = offset + index;
      const step = annotatedSteps[index];
      if (!isTrackableUserStep(step)) continue;
      if ((step as Record<string, unknown>).clientMessageId) continue;

      const position = state.pending.findIndex(
        ({ minStepOffset, endOffset }) =>
          stepOffset >= minStepOffset && stepOffset < endOffset,
      );
      if (position < 0) continue;

      const [pending] = state.pending.splice(position, 1);
      setAnnotatedStep(index, pending.clientMessageId);
      state.confirmedByStepOffset.set(stepOffset, {
        clientMessageId: pending.clientMessageId,
        expiresAt: now + TTL_MS,
      });
    }

    if (state.pending.length === 0 && state.confirmedByStepOffset.size === 0) {
      this.conversations.delete(cascadeId);
    }

    return annotatedSteps;
  }

  clearConversation(cascadeId: string): void {
    this.conversations.delete(cascadeId);
  }

  private getState(
    cascadeId: string,
    create: true,
  ): ConversationMessageState;
  private getState(
    cascadeId: string,
    create: false,
  ): ConversationMessageState | undefined;
  private getState(
    cascadeId: string,
    create: boolean,
  ): ConversationMessageState | undefined {
    const existing = this.conversations.get(cascadeId);
    if (existing || !create) return existing;

    const created: ConversationMessageState = {
      pending: [],
      confirmedByStepOffset: new Map(),
    };
    this.conversations.set(cascadeId, created);
    return created;
  }

  private pruneState(state: ConversationMessageState, now: number): void {
    state.pending = state.pending.filter(({ sentAt }) => now - sentAt < TTL_MS);
    for (const [stepOffset, confirmed] of state.confirmedByStepOffset) {
      if (confirmed.expiresAt <= now) {
        state.confirmedByStepOffset.delete(stepOffset);
      }
    }
  }
}

export const messageTracker = new ConversationMessageTracker();
