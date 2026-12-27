/** Says in a word or two what an agent does right now. */

import type {
  ItemStatus,
  Run,
  ToolCategory,
  TranscriptItem,
} from "../contract";
import { isReadingAlong } from "./discussion";
import { isUnfinished, type ThreadState } from "./threadState";

export const THINKING = "Thinking…";
export const WRITING = "Writing…";
export const NEEDS_ANSWER = "Needs your answer";
export const STOPPING = "Stopping…";

/** Dots show that an agent is busy where neither a text nor a request does. */
export const needsDots = (state: string): boolean =>
  state !== WRITING && state !== NEEDS_ANSWER;

const TOOLS: Record<ToolCategory, string> = {
  search: "Searching…",
  web: "Searching the web…",
  read: "Reading…",
  outline: "Reading…",
  inspect: "Reading…",
  list: "Reading…",
  other: "Working…",
};

const UNDER_WAY: ReadonlySet<ItemStatus | undefined> = new Set<ItemStatus>([
  "queued",
  "pending",
  "generating",
  "running",
]);

function stateOfStep(item: TranscriptItem): string {
  switch (item.kind) {
    case "agent_message":
      return item.text ? WRITING : THINKING;
    case "user_message":
      return THINKING;
    case "command":
      return "Running a command…";
    case "file_change":
      return "Editing…";
    case "tool":
      return TOOLS[item.category];
    default:
      return "Working…";
  }
}

/**
 * What an agent at work does, judged by its newest steps.
 *
 * @param afterText What it does as long as nothing has followed on a text.
 */
export function stateOfWork(
  steps: TranscriptItem[],
  afterText = THINKING,
): string {
  let state: string | undefined;
  let hasFollowed = false;
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index];
    if (step.status === "waiting") return NEEDS_ANSWER;
    if (UNDER_WAY.has(step.status)) state ??= stateOfStep(step);
    // Whatever is still open further up runs in the background.
    if (step.kind === "user_message") break;
    if (step.kind === "agent_message" && step.text)
      return state ?? (hasFollowed ? THINKING : afterText);
    hasFollowed ||= step.kind !== "hidden";
  }
  return state ?? THINKING;
}

/** The agent cannot begin yet, for example while another client is at work. */
export const isHeldUp = ({ hint, nativeTurnId }: Run): boolean =>
  hint !== undefined && !nativeTurnId;

/** The agent has another message first, which can itself be held up. */
const isBehind = ({ runs }: ThreadState, run: Run): boolean =>
  run.status === "queued" &&
  Object.values(runs).some(
    (other) =>
      other.id !== run.id &&
      other.participantId === run.participantId &&
      isUnfinished(other),
  );

/** What an agent does in its turn in a thread. */
export function stateOfRun(state: ThreadState, run: Run): string {
  if (run.stopRequestedAt) return STOPPING;
  if (run.status === "waiting") return NEEDS_ANSWER;
  if (isHeldUp(run) || isBehind(state, run)) return "Waiting…";
  if (run.status === "queued") return "Starting…";
  if (isReadingAlong(state, run)) return "Reading along…";
  if (state.drafts[run.id]) return WRITING;
  return stateOfWork((state.activity[run.id] ?? []).map(({ item }) => item));
}
