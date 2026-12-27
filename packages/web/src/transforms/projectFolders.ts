/** Finds folders where a new session can start. */

import type { NativeSession, ProjectRef, Thread } from "../contract";
import { lastPathSegment } from "../utils/workspaceNames";

export interface ProjectFolder {
  name: string;
  /** Absolute path on the machine. */
  path: string;
  /** What Antigravity calls it, if the folder is open there. */
  uri?: string;
}

interface Sources {
  sessions: NativeSession[];
  threads: Thread[];
  /** Folders open in Antigravity on the server's own machine. */
  workspaces: { uri: string; name: string }[];
}

/** file:///home/me/app → /home/me/app and file:///c%3A/app → c:/app */
export function pathFromUri(uri: string): string {
  const path = uri.replace(/^file:\/\//, "");
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // Not encoded.
  }
  return decoded.replace(/^\/(?=[A-Za-z]:)/, "");
}

/** Windows does not tell C:\Work from c:/work. */
const folderKey = (path: string): string =>
  /^[a-z]:/i.test(path) ? path.replace(/\\/g, "/").toLowerCase() : path;

export const isSameFolder = (one: string, other: string): boolean =>
  folderKey(one) === folderKey(other);

/** Known project folders on one machine, the last used one first. */
export function foldersOn(
  environmentId: string,
  { sessions, threads, workspaces }: Sources,
): ProjectFolder[] {
  const used: { project?: ProjectRef; updatedAt: string }[] = [
    ...sessions.filter((session) => session.environmentId === environmentId),
    // A thread names the folder of the first agent that was asked.
    ...threads.filter(
      ({ participants }) =>
        participants.find(({ agent }) => agent)?.agent?.environmentId ===
        environmentId,
    ),
  ];
  used.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const folders = new Map<string, ProjectFolder>();
  const add = (name: string, path?: string) => {
    if (!path) return;
    const key = folderKey(path);
    if (!folders.has(key)) folders.set(key, { name, path });
  };
  for (const { project } of used) if (project) add(project.name, project.path);
  if (environmentId === "local") {
    for (const { name, uri } of workspaces) add(name, pathFromUri(uri));
  }
  return [...folders.values()];
}

/** The folders that Antigravity can begin a chat in. */
export const foldersInAntigravity = (
  workspaces: Sources["workspaces"],
): ProjectFolder[] =>
  workspaces.map(({ uri, name }) => ({ name, path: pathFromUri(uri), uri }));

/**
 * The folder of a project. Copies of it, such as worktrees, have its name too,
 * so the name of the folder itself counts more.
 */
export const folderOf = (
  project: string,
  folders: ProjectFolder[],
): ProjectFolder | undefined =>
  folders.find(({ path }) => lastPathSegment(path) === project) ??
  folders.find(({ name }) => name === project);
