import { useMemo } from "react";
import { agentsApi, threadsApi } from "../api/threads";
import type {
  EnvironmentInfo,
  NativeSession,
  ThreadSummary,
} from "../contract";
import { hasOtherAgents } from "../utils/agents";
import { notSearched } from "../utils/notSearched";
import { usePolling } from "./usePolling";

/** The threads, and every agent and session that can join one. */
export interface AgentDirectory {
  threads: ThreadSummary[];
  environments: EnvironmentInfo[];
  sessions: NativeSession[];
  /** Why there are no threads, if something is wrong with them. */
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
  return useMemo(
    () => ({
      // `usePolling` asks once even if it is not enabled.
      threads: (enabled && threads.data?.threads) || [],
      environments: (enabled && environments.data?.environments) || [],
      sessions: (hasSessions && sessions.data?.sessions) || [],
      problem: (enabled && !threads.data && threads.error) || undefined,
      missing:
        hasSessions && sessions.data
          ? notSearched(
              sessions.data,
              "Older sessions are not in this list, but the search finds them.",
            )
          : [],
      workspaces,
      refresh: () => {
        refreshThreads();
        refreshSessions();
      },
    }),
    [
      enabled,
      hasSessions,
      threads.data,
      threads.error,
      environments.data,
      sessions.data,
      workspaces,
      refreshThreads,
      refreshSessions,
    ],
  );
}
