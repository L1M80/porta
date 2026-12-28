/** Finds folders where a new session can start. */

import type {
  FolderProject,
  NativeSession,
  ProjectRef,
  Thread,
} from "../contract";
import { lastPathSegment } from "../utils/workspaceNames";

export interface ProjectFolder {
  name: string;
  /** Absolute path on the machine. */
  path: string;
  /** What Antigravity calls it, if the folder is open there. */
  uri?: string;
}

interface Sources {
  projects?: FolderProject[];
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
export const folderKey = (path: string): string => {
  const normalized = /^[a-z]:/i.test(path)
    ? path.replace(/\\/g, "/").toLowerCase()
    : path;
  return normalized.replace(/(?<=[^/:])\/+$/, "");
};

export const isSameFolder = (one: string, other: string): boolean =>
  folderKey(one) === folderKey(other);

export function projectAt(projects?: FolderProject[], path?: string) {
  return path
    ? projects?.find((one) => isSameFolder(one.path, path))
    : undefined;
}

/** The project path belongs to the first agent, not to every participant. */
export function localThreadPath(thread: Thread) {
  const first = thread.participants.find(({ agent }) => agent)?.agent;
  return first?.environmentId === "local" ? thread.project?.path : undefined;
}

/** Known project folders on one machine, the last used one first. */
export function foldersOn(
  environmentId: string,
  { sessions, threads, workspaces, projects = [] }: Sources,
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
    for (const { name, path } of projects) add(name, path);
  }
  return [...folders.values()];
}

/** The folders that Antigravity can begin a chat in. */
export function foldersInAntigravity(
  workspaces: Sources["workspaces"],
  projects: FolderProject[] = [],
): ProjectFolder[] {
  const open = workspaces.map(({ uri, name }) => ({
    name,
    path: pathFromUri(uri),
    uri,
  }));
  // Prefer the workspace's exact URI. Antigravity can compare it as text.
  const known = new Set(open.map(({ path }) => folderKey(path)));
  return [
    ...open,
    ...projects.filter(({ path }) => !known.has(folderKey(path))),
  ];
}

/** An address can distinguish two folders even when they have the same name. */
export function newChatPath(
  name: string,
  id?: string,
  settings = false,
): string {
  return (
    `/${encodeURIComponent(name)}` +
    (settings ? "/settings" : "") +
    (id ? `?folder=${encodeURIComponent(id)}` : "")
  );
}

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
