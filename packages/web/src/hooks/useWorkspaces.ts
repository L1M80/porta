import { useEffect, useMemo, useReducer, useState } from "react";
import { api, ContractMismatchError } from "../api/client";
import { retryPause } from "../utils/retry";
import {
  workspaceNameFromMetadata,
  workspaceNameFromUri,
} from "../utils/workspaceNames";
import { useAppResume } from "./useAppResume";

/** Extract a short slug from a workspace URI: file:///home/user/work/porta → porta */
function slugFromUri(uri: string): string {
  return workspaceNameFromUri(uri);
}

interface Workspace {
  uri: string;
  name: string;
}

/** Resolve a slug back to a full workspace URI using the workspace list. */
function uriFromSlug(
  slug: string,
  workspaces: Workspace[],
): string | undefined {
  return workspaces.find((w) => slugFromUri(w.uri) === slug)?.uri;
}

interface ConversationEntry {
  id: string;
  summary: {
    lastModifiedTime?: string;
    workspaces?: {
      workspaceFolderAbsoluteUri?: string;
      repository?: { computedName?: string };
    }[];
  };
}

/** What Antigravity has open. */
type OpenWorkspaces = { workspaceUri: string }[];

/** Puts together what Antigravity has open and what its conversations name. */
function merge(
  open: OpenWorkspaces,
  conversations: ConversationEntry[],
): Workspace[] {
  const names = new Map<string, string>();
  const recency = new Map<string, number>();
  for (const { summary } of conversations) {
    const workspace = summary.workspaces?.[0];
    const uri = workspace?.workspaceFolderAbsoluteUri;
    const name = workspaceNameFromMetadata(workspace);
    if (!uri || !name) continue;
    names.set(uri, name);
    const time = new Date(summary.lastModifiedTime || 0).getTime();
    recency.set(uri, Math.max(time, recency.get(uri) ?? 0));
  }
  for (const { workspaceUri: uri } of open) {
    names.set(uri, workspaceNameFromUri(uri));
    // One without conversations stays at the very top of the list.
    if (!recency.has(uri)) recency.set(uri, Number.MAX_SAFE_INTEGER);
  }
  return Array.from(names, ([uri, name]) => ({ uri, name })).sort(
    (a, b) => recency.get(b.uri)! - recency.get(a.uri)!,
  );
}

const NOTHING_OPEN: OpenWorkspaces = [];

interface UseWorkspacesResult {
  workspaces: Workspace[];
  currentWorkspaceUri: string | undefined;
  /** False until Porta was asked, and once more when Antigravity starts. */
  isLoaded: boolean;
}

/**
 * Merge workspace sources: LS API + conversation metadata.
 * Returns a stable list of known workspaces and the resolved URI for the current URL slug.
 */
export function useWorkspaces(
  conversations: ConversationEntry[],
  projectSlug: string | undefined,
  /** Whether Antigravity answers. It can start later than the page. */
  connected: boolean,
): UseWorkspacesResult {
  const [answer, setAnswer] = useState<{
    connected: boolean;
    /** Undefined as long as every request has failed. */
    open?: OpenWorkspaces;
  }>();
  const { open = NOTHING_OPEN } = answer ?? {};
  const [resume, refresh] = useReducer((count: number) => count + 1, 0);
  useAppResume(refresh, { enabled: connected });

  useEffect(() => {
    let isOld = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async (failedBefore = 0) => {
      try {
        const { workspaceInfos } = await api.getWorkspaces();
        if (isOld) return;
        setAnswer({ connected, open: workspaceInfos ?? [] });
        // A new workspace may have no conversations yet. A background page
        // catches up on resume instead of polling while it is hidden.
        if (connected)
          timer = setTimeout(() => {
            if (!document.hidden) void ask();
          }, 30_000);
      } catch (err) {
        if (isOld) return;
        // A server without Antigravity does not know the path.
        const isHopeless = err instanceof ContractMismatchError;
        // What was open before still counts.
        setAnswer((before) => ({
          connected,
          open: isHopeless ? [] : before?.open,
        }));
        if (isHopeless) return;
        timer = setTimeout(
          () => void ask(failedBefore + 1),
          retryPause(failedBefore),
        );
      }
    };
    void ask();
    return () => {
      isOld = true;
      clearTimeout(timer);
    };
  }, [conversations, connected, resume]);

  const workspaces = useMemo(
    () => merge(open, conversations),
    [open, conversations],
  );
  const currentWorkspaceUri = useMemo(
    () => (projectSlug ? uriFromSlug(projectSlug, workspaces) : undefined),
    [projectSlug, workspaces],
  );

  return {
    workspaces,
    currentWorkspaceUri,
    // Without any, a chat would begin outside of its project.
    isLoaded:
      answer?.connected === connected &&
      (!!answer.open || workspaces.length > 0),
  };
}

export { slugFromUri, uriFromSlug };
