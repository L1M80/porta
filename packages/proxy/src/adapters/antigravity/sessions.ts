/** Lists and reads the conversations of Antigravity as sessions. */

import { createHash } from "node:crypto";
import type { ProjectRef } from "../../contract/index.js";
import { KNOWN_APP_DATA_DIRS, getPrimaryWorkspaceUri } from "../../metadata.js";
import {
  discovery,
  normalizeWorkspaceId,
  rpc,
  servesAllProjects,
  uriToWorkspaceId,
} from "../../routing.js";
import { isSamePath } from "../../file-paths.js";
import { hasInName } from "../../name-search.js";
import { withTimeout } from "../../with-timeout.js";
import {
  AdapterError,
  type AdapterSession,
  type ReadSessionOptions,
  type SessionHistory,
  type SessionPage,
  type SessionQuery,
  type SessionTurn,
} from "../types.js";
import type { LSInstance } from "../../discovery.js";
import { countMissing, limitImages } from "../turn-images.js";
import {
  RUN_STATUS,
  WorkspaceNotOpenError,
  fetchTrajectory,
  useOwnWindow,
} from "./conversations.js";
import {
  MAX_CONVERSATIONS,
  findOnDisk,
  isLoading,
  loadFromDisk,
} from "./disk.js";
import { NOT_RUNNING, appClosed, noAnswer, sessionGone } from "./errors.js";
import { projectFromUri } from "./folders.js";
import type { NativeStep } from "./steps.js";
import { readStepPage } from "./transcript.js";
import {
  answerOf,
  imagesOf,
  isoTime,
  outcomeOf,
  promptOf,
  splitTurns,
  startOf,
  turnIdAt,
  type NativeTurn,
} from "./turns.js";

/** How many steps to read first. Each further page is twice as long. */
const FIRST_PAGE = 100;

/** How long the agent may take to begin. Until then, it looks idle. */
const STARTING_MS = 5_000;

/** What takes longer to load from disk is in the next list. */
const LOADING_MS = 5_000;

// ── List ──

/** What a Language Server tells about a conversation without its steps. */
interface Summary {
  /** The title. */
  summary?: string;
  status?: string;
  stepCount?: number;
  createdTime?: string;
  lastModifiedTime?: string;
  /** Place and time of the newest message. */
  lastUserInputStepIndex?: number;
  lastUserInputTime?: string;
}

/** A conversation, and the Language Server that has it in memory. */
interface Loaded {
  summary: Summary;
  instance: LSInstance;
  /** Its project is open somewhere. Without that, nobody can continue it. */
  isOpen: boolean;
}

export async function listSessions({
  project,
  text,
  limit,
}: SessionQuery): Promise<SessionPage> {
  const wanted = text?.trim() ?? "";
  let loaded = await fetchLoaded();
  const { hasNew, leftOut } = await loadRecent(loaded);
  if (hasNew) loaded = await fetchLoaded();
  const sessions = [...loaded]
    .filter(([, { summary, isOpen }]) => isOpen && !isBlank(summary))
    .map(([id, { summary }]) => toSession(id, summary))
    .filter(
      (session) =>
        (!project || belongsTo(session.project, project)) &&
        hasInName(session, wanted),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  // A plain list does not say this, because no search finds them either.
  const isIncomplete = !!wanted && leftOut.some((id) => !loaded.has(id));
  return {
    sessions: sessions.slice(0, limit),
    truncated: sessions.length > limit || isIncomplete,
  };
}

/**
 * Loads the latest conversations that are only on disk. Leaves out older ones,
 * and those that take too long.
 */
async function loadRecent(
  loaded: Map<string, Loaded>,
): Promise<{ hasNew: boolean; leftOut: string[] }> {
  const instances = await discovery.getInstances();
  const onDisk = await findOnDisk(instances.map((one) => one.appDataDir));
  const times = new Map(onDisk.map(({ id, mtime }) => [id, mtime]));
  for (const [id, { summary }] of loaded) {
    times.set(id, isoTime(summary.lastModifiedTime) ?? "");
  }
  const ids = [...times]
    .sort(([, a], [, b]) => b.localeCompare(a))
    .map(([id]) => id);
  const isMissing = (id: string) => !loaded.has(id);
  const recent = ids.slice(0, MAX_CONVERSATIONS).filter(isMissing);
  const older = ids.slice(MAX_CONVERSATIONS).filter(isMissing);
  const work = loadFromDisk(recent, instances);
  const added = await withTimeout(work, LOADING_MS).catch(() => 1);
  return {
    hasNew: added > 0,
    leftOut: [...recent.filter(isLoading), ...older],
  };
}

/**
 * What the Language Servers have in memory, by conversation ID. Several can
 * know the same conversation, and the one with the most steps is up to date.
 */
export async function fetchLoaded(
  isRetry = false,
): Promise<Map<string, Loaded>> {
  const instances = await discovery.getInstances();
  if (instances.length === 0) {
    throw new AdapterError("agent_unavailable", NOT_RUNNING);
  }
  const open = new Set(
    instances.flatMap(({ workspaceId }) =>
      workspaceId ? [normalizeWorkspaceId(workspaceId)] : [],
    ),
  );
  const isOpenIn = (instance: LSInstance, summary: Summary) => {
    const uri = getPrimaryWorkspaceUri(summary);
    return (
      servesAllProjects(instance) ||
      !uri ||
      open.has(normalizeWorkspaceId(uriToWorkspaceId(uri)))
    );
  };

  const merged = new Map<string, Loaded>();
  const answers = await Promise.allSettled(
    instances.map(async (instance) => {
      const { trajectorySummaries = {} } = await rpc.call<{
        trajectorySummaries?: Record<string, Summary>;
      }>("GetAllCascadeTrajectories", {}, instance);
      for (const [id, summary] of Object.entries(trajectorySummaries)) {
        const known = merged.get(id);
        const isLonger =
          !known || (summary.stepCount ?? 0) > (known.summary.stepCount ?? 0);
        merged.set(id, {
          ...(isLonger ? { summary, instance } : known),
          isOpen: known?.isOpen || isOpenIn(instance, summary),
        });
      }
    }),
  );
  if (answers.every(({ status }) => status === "rejected")) {
    if (isRetry) throw noAnswer();
    // After a restart, Antigravity has another address. Now Porta looks for it.
    return fetchLoaded(true);
  }
  return merged;
}

/** Undefined when no Language Server has the conversation in memory. */
export async function findSummary(
  id: string,
): Promise<AdapterSession | undefined> {
  const loaded = (await fetchLoaded()).get(id);
  return loaded && toSession(id, loaded.summary);
}

/** The conversations in which an agent is at work right now. */
export async function findRunning(): Promise<string[]> {
  return [...(await fetchLoaded())].flatMap(([id, { summary }]) =>
    summary.status === RUN_STATUS.RUNNING ? [id] : [],
  );
}

/** Without a title and without steps, there is nothing to recognize or continue. */
function isBlank({ summary, stepCount, status }: Summary): boolean {
  return !summary?.trim() && (!stepCount || status === RUN_STATUS.UNLOADED);
}

function toSession(id: string, summary: Summary): AdapterSession {
  const workspaceUri = getPrimaryWorkspaceUri(summary);
  const createdAt = isoTime(summary.createdTime);
  return {
    nativeSessionId: id,
    title: summary.summary?.trim() || "Untitled conversation",
    project: workspaceUri ? projectFromUri(workspaceUri) : undefined,
    createdAt,
    updatedAt:
      isoTime(summary.lastModifiedTime) ??
      createdAt ??
      new Date(0).toISOString(),
    activity: summary.status === RUN_STATUS.RUNNING ? "running" : "idle",
  };
}

function belongsTo(project: ProjectRef | undefined, wanted: string): boolean {
  return /[\\/]/.test(wanted)
    ? !!project?.path && isSamePath(project.path, wanted)
    : project?.name.toLowerCase() === wanted.toLowerCase();
}

// ── Read ──

interface ReadOptions extends ReadSessionOptions {
  /** Rejects when the project is not open, because nobody can go on then. */
  toContinue?: boolean;
}

export async function readSession(
  id: string,
  {
    limit,
    unlessRevision,
    withImages,
    steerKeys,
    toContinue = false,
  }: ReadOptions,
): Promise<SessionHistory | null> {
  const { session, newestTurn } = await findSession(id, toContinue);
  const { status = RUN_STATUS.IDLE, numTotalSteps = 0 } =
    await fetchTrajectory(id);

  let offset = Math.max(0, numTotalSteps - FIRST_PAGE);
  let steps = await readSteps(id, offset, numTotalSteps);
  // Text is written in place, but only near the end. Older steps stay the same.
  const revision = createHash("sha256")
    .update(
      JSON.stringify([
        session.title,
        status,
        numTotalSteps,
        newestTurn,
        steps,
        steerKeys,
      ]),
    )
    .digest("hex");
  if (revision === unlessRevision) return null;

  // One turn more than wanted, because that tells whether there are older ones.
  let pageSize = 2 * FIRST_PAGE;
  const split = () => splitTurns(offset, steps, newestTurn, steerKeys);
  // A page may start inside a long turn. Its orphaned updates cannot be
  // grouped until we have read their original input as well.
  const enough = () => {
    const page = split();
    return (
      page.length > limit &&
      (!steerKeys?.length ||
        page
          .slice(0, page.length - limit)
          .some((t) => !t.steps[0].metadata?.isInterruptingStep))
    );
  };
  while (offset > 0 && !enough()) {
    const start = Math.max(0, offset - pageSize);
    steps = [...(await readSteps(id, start, offset)), ...steps];
    offset = start;
    pageSize *= 2;
  }

  const all = split();
  // When the newest message is not known, the steps after it still tell this.
  const newest = all.at(-1) ?? { id: "", index: offset, steps };
  const isAtWork = outcomeOf(newest, status).status === "running";
  const turns = all
    .map((turn, index) =>
      toTurn(turn, index === all.length - 1 ? status : undefined),
    )
    .slice(-limit);
  return {
    session: {
      ...session,
      activity:
        isAtWork || turns.at(-1)?.status === "running" ? "running" : "idle",
    },
    turns: limitImages(turns, withImages),
    truncated: all.length > limit,
    ...(isAtWork ? { isInUse: true } : {}),
    revision,
  };
}

/** Rejects when no Language Server has the conversation, in memory or on disk. */
async function findSession(
  id: string,
  toContinue: boolean,
): Promise<{ session: AdapterSession; newestTurn?: string }> {
  const { summary, instance } =
    (await fetchLoaded()).get(id) ?? (await loadConversation(id));
  const uri = getPrimaryWorkspaceUri(summary);
  if (uri) {
    const isOpen = await useOwnWindow(id, uri, instance);
    if (toContinue && !isOpen) throw new WorkspaceNotOpenError(uri);
  }
  const { lastUserInputStepIndex = 0, lastUserInputTime } = summary;
  return {
    session: toSession(id, summary),
    // Known also when its message cannot be read.
    newestTurn: turnIdAt(lastUserInputStepIndex, lastUserInputTime),
  };
}

/** Reading a conversation makes a Language Server load it from disk. */
async function loadConversation(
  id: string,
): Promise<Pick<Loaded, "summary"> & Partial<Loaded>> {
  const trajectory = await fetchTrajectory(id).catch(() => undefined);
  const loaded = (await fetchLoaded()).get(id);
  if (loaded) return loaded;
  if (trajectory?.numTotalSteps) return { summary: {} };
  throw (await isInClosedApp(id)) ? appClosed() : sessionGone();
}

/** Antigravity and Antigravity IDE cannot read each other's conversations. */
async function isInClosedApp(id: string): Promise<boolean> {
  const instances = await discovery.getInstances();
  const running = new Set(instances.map(({ appDataDir }) => appDataDir));
  const closed = KNOWN_APP_DATA_DIRS.filter((app) => !running.has(app));
  // Without a name, the running one can be any of them.
  if (running.has(undefined) || closed.length === 0) return false;
  return (await findOnDisk(closed)).some((one) => one.id === id);
}

/** The steps from `start` up to `end`, or fewer when some were undone. */
export async function readSteps(
  id: string,
  start: number,
  end: number,
): Promise<NativeStep[]> {
  const steps: NativeStep[] = [];
  while (start + steps.length < end) {
    const offset = start + steps.length;
    const page = await readStepPage(id, { offset, limit: end - offset });
    if (page.steps.length === 0) break;
    steps.push(...(page.steps as NativeStep[]));
  }
  return steps;
}

/** Leave `runStatus` out for a turn that is not the newest one. */
function toTurn(turn: NativeTurn, runStatus?: string): SessionTurn {
  const startedAt = startOf(turn);
  const isStarting =
    runStatus !== undefined &&
    turn.steps.length === 1 &&
    startedAt !== undefined &&
    Date.now() - Date.parse(startedAt) < STARTING_MS;
  const { status } = outcomeOf(turn, runStatus);
  return {
    id: turn.id,
    status: isStarting
      ? "running"
      : status === "canceled"
        ? "interrupted"
        : status,
    startedAt,
    // Antigravity stores no `promptId` with it.
    prompt: promptOf(turn),
    ...countMissing(imagesOf(turn)),
    answer: answerOf(turn),
  };
}
