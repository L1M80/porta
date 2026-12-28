/** Puts conversations, threads and native sessions into one list by project. */

import type {
  FolderProject,
  NativeSession,
  SessionRef,
  ThreadSummary,
} from "../contract";
import type { ConversationEntry } from "../hooks/useConversations";
import {
  ANTIGRAVITY,
  isSameAgent,
  LOCAL_ANTIGRAVITY,
  sessionKey,
} from "../utils/agents";
import { workspaceNameFromMetadata } from "../utils/workspaceNames";
import { NEEDS_ANSWER } from "./agentState";
import { folderKey, localThreadPath, pathFromUri } from "./projectFolders";
import { activeAgents } from "./threadTimeline";

/** What the screen says where a project is missing. */
export const NO_PROJECT = "No Workspace";
/** A chat gets its title once Antigravity has read the first message. */
export const UNTITLED = "Chat";

export interface SidebarEntry {
  /** Unique in the list. */
  key: string;
  /**
   * A conversation is one chat with Antigravity. A session belongs to another
   * agent and has no thread yet: opening it makes one.
   */
  kind: "conversation" | "thread" | "session";
  /** ID of the conversation, thread or session. */
  id: string;
  title: string;
  /** Names of the agents that take part. */
  agents: string[];
  /** Missing when it belongs to none. */
  project?: string;
  /** Only folders on the server itself can match a saved project. */
  localPath?: string;
  /** Empty when nobody knows. */
  updatedAt: string;
  /** How long a chat with Antigravity is. */
  steps?: number;
  status: "idle" | "running" | "waiting";
  /** Not in use any more. Shown less prominently. */
  dimmed: boolean;
  /** Why nobody can read it. To delete it would destroy what can be repaired. */
  damaged?: string;
  /** Keys of the sessions that go on in this thread. */
  sessions?: string[];
  /** The session to open. Only for kind "session". */
  session?: SessionRef;
}

export interface ProjectGroup {
  /** Missing for what belongs to none. */
  project?: string;
  folder?: FolderProject;
  entries: SidebarEntry[];
}

type NameOf = (session: NativeSession) => string;

interface Sources {
  conversations: ConversationEntry[];
  threads: ThreadSummary[];
  sessions: NativeSession[];
  nameOf: NameOf;
}

const projectOf = ({ summary }: ConversationEntry): string | undefined =>
  summary.projectName ||
  workspaceNameFromMetadata(summary.workspaces?.[0], {
    collapseAntigravityPlayground: true,
  });

const pathOf = ({ summary }: ConversationEntry) => {
  const uri = summary.workspaces?.[0]?.workspaceFolderAbsoluteUri;
  return uri && pathFromUri(uri);
};

/** A chat with Antigravity. The search knows no more than its title. */
export const chatEntry = (
  id: string,
  title: string,
  more: Partial<SidebarEntry> = {},
): SidebarEntry => ({
  key: sessionKey({ ...LOCAL_ANTIGRAVITY, nativeSessionId: id }),
  kind: "conversation",
  id,
  title,
  agents: [ANTIGRAVITY],
  updatedAt: "",
  status: "idle",
  dimmed: false,
  ...more,
});

export function sessionEntry(
  session: NativeSession,
  nameOf: NameOf,
): SidebarEntry {
  const { nativeSessionId: id, title, updatedAt } = session;
  const status = session.activity === "running" ? "running" : "idle";
  const known = {
    project: session.project?.name,
    localPath:
      session.environmentId === "local" ? session.project?.path : undefined,
    updatedAt,
    status,
  } as const;
  if (isSameAgent(session, LOCAL_ANTIGRAVITY))
    return chatEntry(id, title, known);
  return {
    key: sessionKey(session),
    kind: "session",
    id,
    title,
    agents: [nameOf(session)],
    dimmed: false,
    session,
    ...known,
  };
}

/** `chat` is the one that the thread was made from, if there is one. */
export const threadEntry = (
  thread: ThreadSummary,
  chat?: ConversationEntry,
): SidebarEntry => ({
  key: thread.id,
  kind: "thread",
  id: thread.id,
  title: thread.title,
  agents: activeAgents(thread.participants).map(({ name }) => name),
  // It stays where the chat was, whatever the folder is called.
  project: (chat && projectOf(chat)) ?? thread.project?.name,
  localPath: (chat && pathOf(chat)) ?? localThreadPath(thread),
  updatedAt: thread.updatedAt,
  status: thread.status,
  dimmed: !!thread.damaged,
  damaged: thread.damaged,
  sessions: thread.sessions.map(sessionKey),
});

/** The chat that a thread was made from, as long as it is in the list. */
function chatOf(
  { participants }: ThreadSummary,
  conversations: ConversationEntry[],
): ConversationEntry | undefined {
  const first = participants.find(({ agent }) => agent)?.agent;
  return first && isSameAgent(first, LOCAL_ANTIGRAVITY)
    ? conversations.find(({ id }) => id === first.nativeSessionId)
    : undefined;
}

export function toSidebarEntries({
  conversations,
  threads,
  sessions,
  nameOf,
}: Sources): SidebarEntry[] {
  const fromThreads = threads.map((thread) =>
    threadEntry(thread, chatOf(thread, conversations)),
  );
  const fromConversations = conversations.map((conversation) => {
    const { id, summary } = conversation;
    const isRunning = summary.status === "CASCADE_RUN_STATUS_RUNNING";
    return chatEntry(id, summary.summary || UNTITLED, {
      project: projectOf(conversation),
      localPath: pathOf(conversation),
      updatedAt: summary.lastModifiedTime,
      steps: summary.stepCount,
      status: isRunning ? "running" : "idle",
      dimmed: summary.status === "CASCADE_RUN_STATUS_UNLOADED",
    });
  });
  const fromSessions = sessions
    // Its chats have a list of their own. What that leaves out is deleted.
    .filter((session) => !isSameAgent(session, LOCAL_ANTIGRAVITY))
    .filter(({ threadId }) => !threadId)
    .map((session) => sessionEntry(session, nameOf));

  // What continues in a thread is in the list once, as the thread.
  const inThread = new Set(
    threads.flatMap(({ sessions }) => sessions.map(sessionKey)),
  );
  return [
    ...fromThreads,
    ...[...fromConversations, ...fromSessions].filter(
      ({ key }) => !inThread.has(key),
    ),
  ];
}

/** The entry that leads to something. A session can go on in a thread. */
export const findEntry = (
  entries: SidebarEntry[],
  key: string,
): SidebarEntry | undefined =>
  entries.find((entry) => entry.key === key || entry.sessions?.includes(key));

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/** What stands below a title in the list. */
export function describeEntry(
  { damaged, status, updatedAt, steps, agents }: SidebarEntry,
  /** Whether it matters who takes part. */
  showsAgents: boolean,
): string {
  if (damaged) return damaged;
  return [
    status === "waiting" ? NEEDS_ANSWER : updatedAt && relativeTime(updatedAt),
    steps !== undefined && `${steps} steps`,
    showsAgents && agents.join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
}

const URGENCY = { waiting: 0, running: 1, idle: 2 };

const timeOf = ({ updatedAt }: SidebarEntry) =>
  updatedAt ? new Date(updatedAt).getTime() : 0;

const byUrgency = (a: SidebarEntry, b: SidebarEntry) =>
  URGENCY[a.status] - URGENCY[b.status] || timeOf(b) - timeOf(a);

/** Groups by project. Whatever needs attention comes first. */
export function groupByProject(
  entries: SidebarEntry[],
  projects: FolderProject[] = [],
): ProjectGroup[] {
  // A saved folder owns only its exact matches. Everything else still groups
  // by project name across machines, even after a folder is removed.
  const saved = new Map(projects.map((one) => [folderKey(one.path), one]));
  const groups = new Map<FolderProject | string | undefined, ProjectGroup>();
  for (const folder of projects) {
    groups.set(folder, { folder, project: folder.name, entries: [] });
  }
  for (const entry of entries) {
    const folder = entry.localPath
      ? saved.get(folderKey(entry.localPath))
      : undefined;
    const key = folder ?? entry.project;
    const group = groups.get(key) ?? { project: entry.project, entries: [] };
    group.entries.push(entry);
    groups.set(key, group);
  }

  const rank = ({ project, entries, folder }: ProjectGroup) => [
    project === undefined ? 1 : 0,
    !folder && entries.every(({ dimmed }) => dimmed) ? 1 : 0,
    URGENCY[entries[0]?.status ?? "idle"],
    folder ? 0 : 1,
    -Math.max(0, ...entries.map(timeOf)),
  ];
  for (const group of groups.values()) group.entries.sort(byUrgency);
  return [...groups.values()].sort((a, b) => {
    const other = rank(b);
    const differences = rank(a).map((value, i) => value - other[i]);
    return differences.find((difference) => difference !== 0) ?? 0;
  });
}
