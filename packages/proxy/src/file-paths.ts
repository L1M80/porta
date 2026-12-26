/**
 * Paths of files and folders. Some agents name them as file URIs.
 *
 * An agent can run on another system than Porta, such as on Windows next to a
 * Porta in WSL. A path is therefore read by its own form.
 */

const isWindowsPath = (path: string) => /^([a-z]:|\\\\)/i.test(path);

export const isFullPath = (path: string) =>
  path.startsWith("/") || /^([a-z]:[\\/]|\\\\)/i.test(path);

/** Undefined for a folder that is not in a file system, such as a remote one. */
export function pathFromUri(uri: string): string | undefined {
  const [, host = "", encoded] = /^file:\/\/([^/]*)(\/.*)$/i.exec(uri) ?? [];
  if (!encoded) return undefined;
  const path = decodeUri(encoded);
  const [, drive, rest = ""] = /^\/([a-z]):(.*)$/i.exec(path) ?? [];
  if (drive) return withoutEnd(`${drive.toUpperCase()}:${backslashes(rest)}`);
  if (host && host !== "localhost")
    return withoutEnd(`\\\\${host}${backslashes(path)}`);
  return withoutEnd(path);
}

export function uriFromPath(path: string): string {
  const slashes = isWindowsPath(path) ? path.replaceAll("\\", "/") : path;
  const encoded = encodeURI(slashes).replace(/[?#]/g, encodeURIComponent);
  if (slashes.startsWith("//")) return `file:${encoded}`;
  return slashes.startsWith("/") ? `file://${encoded}` : `file:///${encoded}`;
}

export const isSamePath = (a: string, b: string): boolean =>
  comparablePath(a) === comparablePath(b);

/** The same for every way to write a path, also as a URI. */
function comparablePath(pathOrUri: string): string {
  const path = pathFromUri(pathOrUri) ?? pathOrUri;
  return isWindowsPath(path)
    ? withoutEnd(backslashes(path)).toLowerCase()
    : withoutEnd(path);
}

const backslashes = (path: string) => path.replaceAll("/", "\\");

/** Keeps the separator that is all of "/" and part of "C:\". */
const withoutEnd = (path: string) => path.replace(/(?<=[^\\/:])[\\/]+$/, "");

export function decodeUri(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // Not encoded.
  }
}
