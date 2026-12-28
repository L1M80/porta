/**
 * Projects as Claude Code stores them: one folder for each working directory,
 * named after its path. Different paths can lead to the same name, so the
 * folder only narrows a search.
 *
 * Paths come from transcripts, which can have been written on another system.
 * They are therefore not read with the rules of the one that runs Porta.
 */

/** Longer names are cut here, and a hash follows. */
const MAX_FOLDER_NAME = 200;

const encode = (path: string) => path.replace(/[^a-zA-Z0-9]/g, "-");
export const isPath = (project: string) => /[\\/]/.test(project);
const isWindowsPath = (path: string) => /^([a-z]:|\\\\)/i.test(path);

export function projectName(cwd: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;
}

/** True for the folder that Claude Code made for this working directory. */
export function isFolderOf(folder: string, cwd: string): boolean {
  const name = encode(cwd);
  return name.length > MAX_FOLDER_NAME
    ? folder.startsWith(name.slice(0, MAX_FOLDER_NAME))
    : encode(folder) === name;
}

/** False when no session in this folder can belong to the project. */
export function mayBelongTo(folder: string, project: string): boolean {
  if (folder.length > MAX_FOLDER_NAME) return true;
  const name = encode(folder).toLowerCase();
  const wanted = encode(project).toLowerCase();
  return isPath(project)
    ? withoutDashes(name) === withoutDashes(wanted)
    : name.endsWith(`-${wanted}`);
}

export function belongsTo(cwd: string, project: string): boolean {
  return isPath(project)
    ? comparable(cwd) === comparable(project)
    : projectName(cwd).toLowerCase() === project.toLowerCase();
}

/** Separators at the end of a path became dashes, too. */
const withoutDashes = (name: string) => name.replace(/-+$/, "");
const withoutEnd = (path: string) => path.replace(/[\\/]+$/, "");

const comparable = (path: string) =>
  isWindowsPath(path)
    ? withoutEnd(path).replaceAll("/", "\\").toLowerCase()
    : withoutEnd(path);
