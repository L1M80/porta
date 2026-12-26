import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/** Where Porta keeps its threads and machines. */
export function findDataFolder({ PORTA_DATA_DIR }: NodeJS.ProcessEnv): string {
  if (!PORTA_DATA_DIR) return join(homedir(), ".porta");
  // The setting comes from a file, where no shell replaces the "~".
  const path = /^~[\\/]/.test(PORTA_DATA_DIR)
    ? join(homedir(), PORTA_DATA_DIR.slice(2))
    : PORTA_DATA_DIR;
  if (isAbsolute(path)) return path;
  throw new Error(
    `PORTA_DATA_DIR is "${PORTA_DATA_DIR}". It has to be the full path of a folder.`,
  );
}
