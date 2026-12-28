import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { AdapterError } from "./types.js";

/**
 * The full path of the folder that a session works in. Fails when it is not
 * there: an agent would start all the same, and then every command would fail.
 */
export async function requireFolder(path: string | undefined): Promise<string> {
  if (!path) {
    throw new AdapterError(
      "agent_error",
      "Choose a project folder for the new session.",
    );
  }
  // A human can have typed it, and no shell has replaced the "~".
  const full = path.replace(/^~(?=[\\/]|$)/, () => homedir());
  // A relative one would be looked for where Porta was started.
  const entry = isAbsolute(full)
    ? await stat(full).catch(() => undefined)
    : undefined;
  if (!entry?.isDirectory()) {
    throw new AdapterError(
      "agent_error",
      `There is no folder ${path} on this machine. Restore it, or choose another one for a new session.`,
    );
  }
  return resolve(full);
}
