/** Puts conversations, threads and native sessions into one list by project. */

import type { NativeSession, SessionRef, ThreadSummary } from "../contract";
import type { ConversationEntry } from "../hooks/useConversations";
import { isSameAgent, LOCAL_ANTIGRAVITY, sessionKey } from "../utils/agents";
import { workspaceNameFromMetadata } from "../utils/workspaceNames";
import { activeAgents } from "./threadTimeline";

const NO_PROJECT = "No Workspace";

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
  project: string;
  /** Empty when nobody knows. */
  updatedAt: string;
  status: "idle" | "running" | "waiting";
  /** Not in use any more. Shown less prominently. */
  dimmed: boolean;
  /** Cannot be read. To delete it would destroy what somebody can repair. */
  damaged?: boolean;
  /** What stands below the title, next to the time. */
  detail: string;
  /** The session to open. Only for kind "session". */
  session?: SessionRef;
}

export interface ProjectGroup {
  name: string;
  entries: SidebarEntry[];
}

interface Sources {
  conversations: ConversationEntry[];
  threads: ThreadSummary[];
  sessions: NativeSession[];
  nameOf: (session: NativeSession) => string;
}

function projectOf({ summary }: ConversationEntry): string | undefined {
  if (summary.projectName) return summary.projectName;
  const name = workspaceNameFromMetadata(summary.workspaces?.[0], {
    collapseAntigravityPlayground: true,
  });
  return name === "Others" ? undefined : name;
}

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
  // What continues in a thread is in the list once, as the thread.
  const inThread = new Set(
    threads.flatMap((thread) => thread.sessions.map(sessionKey)),
  );

  const fromConversations = conversations.flatMap((entry): SidebarEntry[] => {
    const { id, summary } = entry;
    const key = `local/antigravity/${id}`;
    if (inThread.has(key)) return [];
    return [
      {
        key,
        kind: "conversation",
        id,
        title: summary.summary,
        project: projectOf(entry) ?? NO_PROJECT,
        updatedAt: summary.lastModifiedTime,
        status:
          summary.status === "CASCADE_RUN_STATUS_RUNNING" ? "running" : "idle",
        dimmed: summary.status === "CASCADE_RUN_STATUS_UNLOADED",
        detail: `${summary.stepCount} steps`,
      },
    ];
  });

  const fromThreads = threads.map((thread): SidebarEntry => {
    const agents = activeAgents(thread.participants);
    const chat = chatOf(thread, conversations);
    return {
      key: thread.id,
      kind: "thread",
      id: thread.id,
      title: thread.title,
      // It stays where the chat was, whatever the folder is called.
      project: (chat && projectOf(chat)) ?? thread.project?.name ?? NO_PROJECT,
      updatedAt: thread.updatedAt,
      status: thread.status,
      dimmed: !!thread.damaged,
      damaged: !!thread.damaged,
      detail: thread.damaged ?? agents.map(({ name }) => name).join(", "),
    };
  });

  const fromSessions = sessions.flatMap((session): SidebarEntry[] => {
    // Its chats have a list of their own. What that leaves out is deleted, or
    // belongs to another app than the chosen one.
    if (isSameAgent(session, LOCAL_ANTIGRAVITY)) return [];
    const key = sessionKey(session);
    if (session.threadId || inThread.has(key)) return [];
    return [
      {
        key,
        kind: "session",
        id: session.nativeSessionId,
        title: session.title,
        project: session.project?.name ?? NO_PROJECT,
        updatedAt: session.updatedAt,
        status: session.activity === "running" ? "running" : "idle",
        dimmed: false,
        detail: nameOf(session),
        session: {
          environmentId: session.environmentId,
          adapterId: session.adapterId,
          nativeSessionId: session.nativeSessionId,
        },
      },
    ];
  });

  return [...fromThreads, ...fromConversations, ...fromSessions];
}

const URGENCY = { waiting: 0, running: 1, idle: 2 };

const timeOf = ({ updatedAt }: SidebarEntry) =>
  updatedAt ? new Date(updatedAt).getTime() : 0;

const byUrgency = (a: SidebarEntry, b: SidebarEntry) =>
  URGENCY[a.status] - URGENCY[b.status] || timeOf(b) - timeOf(a);

/** Groups by project. Whatever needs attention comes first. */
export function groupByProject(entries: SidebarEntry[]): ProjectGroup[] {
  const groups = new Map<string, SidebarEntry[]>();
  for (const entry of entries) {
    groups.set(entry.project, [...(groups.get(entry.project) ?? []), entry]);
  }

  const rank = ({ name, entries }: ProjectGroup) => [
    name === NO_PROJECT ? 1 : 0,
    entries.every(({ dimmed }) => dimmed) ? 1 : 0,
    URGENCY[entries[0].status],
    -Math.max(...entries.map(timeOf)),
  ];
  return [...groups]
    .map(([name, entries]) => ({ name, entries: entries.sort(byUrgency) }))
    .sort((a, b) => {
      const other = rank(b);
      const differences = rank(a).map((value, i) => value - other[i]);
      return differences.find((difference) => difference !== 0) ?? 0;
    });
}
