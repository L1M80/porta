/** A thread as this app knows it: one snapshot plus everything that followed. */

import type {
  Artifact,
  Message,
  MessagesPage,
  Run,
  RunActivity,
  Thread,
  ThreadApproval,
  ThreadEvent,
  ThreadFrame,
  ThreadSnapshot,
  WorkTask,
} from "../contract";

export interface ThreadState {
  thread: Thread;
  tasks?: WorkTask[];
  artifacts?: Artifact[];
  /** Number of the last event that is part of this state. */
  seq: number;
  /** Oldest first, without gaps up to the newest. */
  messages: Message[];
  hasMoreMessages: boolean;
  runs: Record<string, Run>;
  approvals: Record<string, ThreadApproval>;
  /** By run, in the order the agent did it. */
  activity: Record<string, RunActivity[]>;
  /** By run: the text an agent is still writing. */
  drafts: Record<string, string>;
}

const byId = <T extends { id: string }>(entries: T[]): Record<string, T> =>
  Object.fromEntries(entries.map((entry) => [entry.id, entry]));

const UNFINISHED: ReadonlySet<Run["status"]> = new Set([
  "queued",
  "running",
  "waiting",
]);

export const isUnfinished = (run: Run): boolean => UNFINISHED.has(run.status);

export function fromSnapshot(snapshot: ThreadSnapshot): ThreadState {
  const activity: ThreadState["activity"] = {};
  for (const entry of snapshot.activity) {
    (activity[entry.runId] ??= []).push(entry);
  }
  return {
    thread: snapshot.thread,
    tasks: snapshot.tasks,
    artifacts: snapshot.artifacts,
    seq: snapshot.seq,
    messages: snapshot.messages,
    hasMoreMessages: snapshot.hasMoreMessages,
    runs: byId(snapshot.runs),
    approvals: byId(snapshot.approvals),
    activity,
    drafts: Object.fromEntries(
      snapshot.drafts.map(({ runId, text }) => [runId, text]),
    ),
  };
}

export function addOlderPage(
  state: ThreadState,
  page: MessagesPage,
): ThreadState {
  const known = new Set(state.messages.map(({ id }) => id));
  return {
    ...state,
    messages: [
      ...page.messages.filter(({ id }) => !known.has(id)),
      ...state.messages,
    ],
    hasMoreMessages: page.hasMoreMessages,
    // What is already here is newer than the page.
    runs: { ...byId(page.runs), ...state.runs },
    approvals: { ...byId(page.approvals), ...state.approvals },
  };
}

/**
 * Applies what the server sent. Returns undefined when something is missing in
 * between, so that the caller loads the thread again.
 */
export function applyFrame(
  state: ThreadState,
  frame: ThreadFrame,
): ThreadState | undefined {
  switch (frame.type) {
    case "event":
      if (frame.event.seq <= state.seq) return state;
      if (frame.event.seq !== state.seq + 1) return undefined;
      // Another client can pin work outside our message page. The normal
      // snapshot catch-up includes the source run and its approvals.
      if (
        frame.event.type === "artifact.saved" &&
        !state.runs[frame.event.artifact.runId]
      )
        return undefined;
      return applyEvent({ ...state, seq: frame.event.seq }, frame.event);
    case "activity": {
      const { runId } = frame.activity;
      const entries = state.activity[runId] ?? [];
      return {
        ...state,
        activity: {
          ...state.activity,
          [runId]: replaceOrAppend(entries, frame.activity),
        },
      };
    }
    case "draft": {
      const draft = state.drafts[frame.runId] ?? "";
      const text = draft.slice(0, frame.offset) + frame.text;
      return { ...state, drafts: { ...state.drafts, [frame.runId]: text } };
    }
    case "ready":
    case "reset":
    case "deleted":
      return state;
  }
}

function applyEvent(state: ThreadState, event: ThreadEvent): ThreadState {
  const { thread } = state;
  switch (event.type) {
    case "thread.saved":
      return { ...state, thread: { ...thread, ...event.thread } };
    case "task.saved":
      return {
        ...state,
        tasks: replaceOrAppend(state.tasks ?? [], event.task),
      };
    case "task.removed":
      return {
        ...state,
        tasks: state.tasks?.filter((task) => task.id !== event.id),
      };
    case "artifact.saved":
      return {
        ...state,
        artifacts: replaceOrAppend(state.artifacts ?? [], event.artifact),
      };
    case "artifact.removed":
      return {
        ...state,
        artifacts: state.artifacts?.filter((pin) => pin.id !== event.id),
      };
    case "participant.saved": {
      const participants = replaceOrAppend(
        thread.participants,
        event.participant,
      );
      return { ...state, thread: { ...thread, participants } };
    }
    case "discussion.saved":
      return { ...state, thread: { ...thread, discussion: event.discussion } };
    case "message.saved":
      return { ...state, messages: saveMessage(state, event.message) };
    case "messages.shared": {
      const shared = new Set(event.messageIds);
      return {
        ...state,
        messages: state.messages.map((message) =>
          shared.has(message.id) &&
          !message.audience.includes(event.participantId)
            ? {
                ...message,
                audience: [...message.audience, event.participantId],
              }
            : message,
        ),
      };
    }
    case "run.saved": {
      const drafts = { ...state.drafts };
      // The answer is a message by now.
      if (!isUnfinished(event.run)) delete drafts[event.run.id];
      const runs = { ...state.runs, [event.run.id]: event.run };
      return { ...state, runs, drafts };
    }
    case "approval.saved":
      return {
        ...state,
        approvals: { ...state.approvals, [event.approval.id]: event.approval },
      };
  }
}

function saveMessage(state: ThreadState, message: Message): Message[] {
  const isKnown = state.messages.some(({ id }) => id === message.id);
  // A change to a message further up. It comes with its page.
  if (!isKnown && message.seq < state.seq) return state.messages;
  return replaceOrAppend(state.messages, message);
}

function replaceOrAppend<T extends { id: string }>(
  entries: T[],
  entry: T,
): T[] {
  const index = entries.findIndex(({ id }) => id === entry.id);
  return index < 0
    ? [...entries, entry]
    : entries.map((existing, i) => (i === index ? entry : existing));
}
