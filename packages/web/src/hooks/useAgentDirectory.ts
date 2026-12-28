import { useCallback, useMemo } from "react";
import { agentsApi, threadsApi } from "../api/threads";
import type {
  EnvironmentInfo,
  FolderProject,
  NativeSession,
  ThreadSummary,
} from "../contract";
import { hasOtherAgents } from "../utils/agents";
import { notSearched } from "../utils/notSearched";
import { usePolling } from "./usePolling";

/** The threads, and every agent and session that can join one. */
export interface AgentDirectory {
  threads: ThreadSummary[];
  /** Absent on servers that cannot keep a list of folders. */
  projects?: FolderProject[];
  refreshing?: boolean;
  environments: EnvironmentInfo[];
  sessions: NativeSession[];
  /** Why the threads or folder projects could not be listed. */
  problem?: string;
  /** What `sessions` leaves out, in sentences. */
  missing: string[];
  /** Folders open in Antigravity on the server's own machine. */
  workspaces: { uri: string; name: string }[];
  refresh: () => void;
}

const listSessions = () => agentsApi.sessions({ limit: "300" });

/** Stays empty when the server is from before shared threads. */
export function useAgentDirectory(
  enabled: boolean,
  workspaces: AgentDirectory["workspaces"],
): AgentDirectory {
  const threads = usePolling(threadsApi.list, 15_000, enabled);
  const environments = usePolling(agentsApi.environments, 30_000, enabled);
  // Without other agents, only a thread can be about a session.
  const hasSessions =
    enabled &&
    (hasOtherAgents(environments.data?.environments ?? []) ||
      !!threads.data?.threads.length);
  const sessions = usePolling(listSessions, 60_000, hasSessions);

  const { refresh: refreshThreads } = threads;
  const { refresh: refreshSessions } = sessions;
  // ThreadView refreshes when its status or this callback changes. Starting
  // or completing a refresh must not trigger yet another one.
  const refresh = useCallback(() => {
    refreshThreads();
    refreshSessions();
  }, [refreshThreads, refreshSessions]);
  return useMemo(
    () => ({
      // `usePolling` asks once even if it is not enabled.
      threads: (enabled && threads.data?.threads) || [],
      projects: enabled ? threads.data?.projects : undefined,
      refreshing: threads.loading,
      environments: (enabled && environments.data?.environments) || [],
      sessions: (hasSessions && sessions.data?.sessions) || [],
      problem: enabled
        ? threads.data
          ? threads.data.projectProblem
          : (threads.error ?? undefined)
        : undefined,
      missing:
        hasSessions && sessions.data
          ? notSearched(
              sessions.data,
              "Older sessions are not in this list, but the search finds them.",
            )
          : [],
      workspaces,
      refresh,
    }),
    [
      enabled,
      hasSessions,
      threads.data,
      threads.error,
      threads.loading,
      environments.data,
      sessions.data,
      workspaces,
      refresh,
    ],
  );
}
