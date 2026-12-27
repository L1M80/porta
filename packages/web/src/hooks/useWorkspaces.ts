import { useMemo } from "react";
import { api } from "../api/client";
import {
  workspaceNameFromMetadata,
  workspaceNameFromUri,
} from "../utils/workspaceNames";
import { usePolling } from "./usePolling";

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

/** Puts together what Antigravity has open and what its conversations name. */
function merge(
  open: { workspaceUri: string }[],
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
  const { data, loading } = usePolling(api.getWorkspaces, 30_000, connected);

  const workspaces = useMemo(
    () => merge(data?.workspaceInfos ?? [], conversations),
    [data, conversations],
  );
  const currentWorkspaceUri = useMemo(
    () => (projectSlug ? uriFromSlug(projectSlug, workspaces) : undefined),
    [projectSlug, workspaces],
  );

  return {
    workspaces,
    currentWorkspaceUri,
    // Without any, a chat would begin outside of its project.
    isLoaded: !loading && (!!data || workspaces.length > 0),
  };
}

export { slugFromUri, uriFromSlug };
