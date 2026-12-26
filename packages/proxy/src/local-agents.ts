/** The agents that this machine offers, as the environment variables say. */

import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { AntigravityAdapter } from "./adapters/antigravity/adapter.js";
import { ClaudeCodeAdapter } from "./adapters/claude-code/adapter.js";
import { CodexAdapter } from "./adapters/codex/adapter.js";
import type { AgentAdapter } from "./adapters/types.js";

/** Settings of Porta itself. Some of them are secrets, and agents run commands. */
const PORTA_SETTING = /^(PORTA_|CF_ACCESS_|VITE_API_BASE$)/i;

/**
 * What pnpm, npm and corepack tell a script, such as the one that starts Porta.
 * Names in another case belong to the user, for example NPM_TOKEN.
 */
const SCRIPT_SETTING =
  /^(npm_.*|pnpm_config_verify_deps_before_run|PNPM_SCRIPT_SRC_DIR|PNPM_PACKAGE_NAME|INIT_CWD|NODE|COREPACK_ROOT)$/;

/** Windows also calls the first one "Path". */
const FOLDER_LIST = /^(PATH|NODE_PATH)$/i;

/** The folder with all packages, seen from src/ and from dist/. */
const PORTA_FOLDER = fileURLToPath(new URL("../../..", import.meta.url));

/**
 * Whoever can open Porta can use its agents. So it offers no others than before
 * until somebody names them.
 */
const DEFAULT_AGENTS = ["antigravity"];

const ALL_AGENTS = [
  { adapterId: "antigravity", name: "Antigravity" },
  { adapterId: "codex", name: "Codex" },
  { adapterId: "claude-code", name: "Claude Code" },
];

/**
 * The environment that the user's own terminal gives to a program, without what
 * Porta and its start scripts add. Otherwise, npm would ask Porta's registry
 * and not the one that a project names in its .npmrc, and programs would find
 * packages that their project does not have.
 */
export function terminalEnvironment(
  settings: NodeJS.ProcessEnv,
  portaFolder = PORTA_FOLDER,
  path = process.platform === "win32" ? win32 : posix,
): NodeJS.ProcessEnv {
  const isAdded = (folder: string) => {
    // A relative one leads into the folder where the agent works.
    if (!path.isAbsolute(folder)) return false;
    const way = path.relative(portaFolder, folder);
    const isInPorta = !way.startsWith("..") && !path.isAbsolute(way);
    return isInPorta || path.basename(folder) === "node-gyp-bin";
  };
  // Every script has this one. Without a script, such names are the user's own.
  const isScript = "npm_config_user_agent" in settings;
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(settings)) {
    if (PORTA_SETTING.test(name)) continue;
    if (isScript && SCRIPT_SETTING.test(name)) continue;
    env[name] = value;
    if (!value || !FOLDER_LIST.test(name)) continue;
    const own = value.split(path.delimiter).filter((one) => !isAdded(one));
    if (own.length > 0) env[name] = own.join(path.delimiter);
    else delete env[name];
  }
  return env;
}

/** An agent that is not installed stays in the list and says so. */
export function createLocalAgents(settings: NodeJS.ProcessEnv): AgentAdapter[] {
  const env = terminalEnvironment(settings);
  const { PORTA_AGENTS, PORTA_CODEX_COMMAND, PORTA_CLAUDE_COMMAND } = settings;
  const known: Record<string, () => AgentAdapter> = {
    antigravity: () => new AntigravityAdapter(),
    codex: () =>
      new CodexAdapter({ command: PORTA_CODEX_COMMAND || "codex", env }),
    "claude-code": () =>
      new ClaudeCodeAdapter({ command: PORTA_CLAUDE_COMMAND || "claude", env }),
  };
  const named = (PORTA_AGENTS ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const chosen = named.length > 0 ? named : DEFAULT_AGENTS;
  return [...new Set(chosen)].map((name) => {
    if (!Object.hasOwn(known, name)) {
      const names = Object.keys(known).join(", ");
      throw new Error(
        `PORTA_AGENTS contains "${name}". Choose from: ${names}.`,
      );
    }
    return known[name]();
  });
}

/** The agents that somebody could switch on in addition to these. */
export function agentsOff(adapters: AgentAdapter[]): typeof ALL_AGENTS {
  return ALL_AGENTS.filter(
    ({ adapterId }) => !adapters.some(({ id }) => id === adapterId),
  );
}
