import { delimiter, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import {
  agentsOff,
  createLocalAgents,
  terminalEnvironment,
} from "../local-agents.js";

const fakeAdapter = vi.hoisted(
  () => (id: string) =>
    class {
      readonly id = id;
      constructor(readonly options?: unknown) {}
    },
);

vi.mock("../adapters/antigravity/adapter.js", () => ({
  AntigravityAdapter: fakeAdapter("antigravity"),
}));
vi.mock("../adapters/codex/adapter.js", () => ({
  CodexAdapter: fakeAdapter("codex"),
}));
vi.mock("../adapters/claude-code/adapter.js", () => ({
  ClaudeCodeAdapter: fakeAdapter("claude-code"),
}));

const idsOf = (settings: NodeJS.ProcessEnv) =>
  createLocalAgents(settings).map(({ id }) => id);

it("offers only Antigravity until others are named", () => {
  expect(idsOf({})).toEqual(["antigravity"]);
  expect(idsOf({ PORTA_AGENTS: "" })).toEqual(["antigravity"]);
  expect(idsOf({ PORTA_AGENTS: " , " })).toEqual(["antigravity"]);
  expect(idsOf({ PORTA_CODEX_COMMAND: "codex" })).toEqual(["antigravity"]);
});

it("offers the named agents, each of them once", () => {
  expect(idsOf({ PORTA_AGENTS: " codex , antigravity,codex," })).toEqual([
    "codex",
    "antigravity",
  ]);
});

it("knows which agents are off", () => {
  expect(agentsOff(createLocalAgents({}))).toEqual([
    { adapterId: "codex", name: "Codex" },
    { adapterId: "claude-code", name: "Claude Code" },
  ]);
  const others = createLocalAgents({ PORTA_AGENTS: "claude-code,codex" });
  expect(agentsOff(others)).toEqual([
    { adapterId: "antigravity", name: "Antigravity" },
  ]);
});

it("names the agents to choose from when it does not know one", () => {
  expect(() => createLocalAgents({ PORTA_AGENTS: "codex,claude" })).toThrow(
    'PORTA_AGENTS contains "claude". Choose from: antigravity, codex, claude-code.',
  );
  expect(() => createLocalAgents({ PORTA_AGENTS: "toString" })).toThrow(
    "Choose from",
  );
});

it("starts the commands from the settings, and hides Porta's own settings from them", () => {
  const env = { PATH: "/usr/bin", HTTPS_PROXY: "http://proxy.test" };
  const agents = createLocalAgents({
    ...env,
    PORTA_AGENTS: "antigravity,codex,claude-code",
    PORTA_CODEX_COMMAND: "/opt/codex",
    PORTA_ACCESS_TOKEN: "secret",
    porta_access_token: "secret", // Windows does not care about upper case.
    CF_ACCESS_CLIENT_SECRET: "secret",
  });
  expect(agents).toMatchObject([
    { id: "antigravity" },
    { id: "codex", options: { command: "/opt/codex", env } },
    { id: "claude-code", options: { command: "claude", env } },
  ]);
  expect(JSON.stringify(agents)).not.toContain("secret");
});

it("hides from them what pnpm and npm tell the script that starts Porta", () => {
  const own = {
    NODE_EXTRA_CA_CERTS: "/etc/company.pem",
    NODE_OPTIONS: "--max-old-space-size=4096",
    NPM_CONFIG_PREFIX: "/home/me/.npm-global",
    NPM_TOKEN: "mine",
    NVM_DIR: "/home/me/.nvm",
    PNPM_HOME: "/home/me/.local/share/pnpm",
    pnpm_config_store_dir: "/home/me/store",
  };
  const agents = createLocalAgents({
    ...own,
    PORTA_AGENTS: "codex,claude-code",
    VITE_API_BASE: "https://porta.test",
    COREPACK_ROOT: "/opt/corepack",
    INIT_CWD: "/home/me/porta",
    NODE: "/usr/bin/node",
    PNPM_PACKAGE_NAME: "@porta/proxy",
    PNPM_SCRIPT_SRC_DIR: "/home/me/porta/packages/proxy",
    npm_config_registry: "https://registry.npmjs.org/",
    npm_config_user_agent: "pnpm/10.20.0 npm/? node/v22.21.0 linux x64",
    npm_lifecycle_event: "dev",
    pnpm_config_verify_deps_before_run: "false",
  });
  expect(agents).toHaveLength(2);
  for (const agent of agents) {
    expect(agent).toHaveProperty("options.env", own);
  }
});

it("keeps such settings when no script has started Porta", () => {
  const env = { npm_config_registry: "https://npm.company.test/" };
  expect(terminalEnvironment(env)).toEqual(env);
});

it("takes the folders of Porta out of the lists, and keeps the others in their order", () => {
  const inPorta = (folder: string) =>
    join(fileURLToPath(new URL("../../../..", import.meta.url)), folder);
  const list = (...folders: string[]) => folders.join(delimiter);
  const modules = inPorta("node_modules/.pnpm/node_modules");
  const own = {
    NODE_PATH: "/home/me/modules",
    PATH: list("/home/me/bin", "", "node_modules/.bin", "/usr/bin"),
  };
  expect(
    terminalEnvironment({
      NODE_PATH: list(modules, own.NODE_PATH),
      PATH: list(
        inPorta("packages/proxy/node_modules/.bin"),
        "/opt/pnpm/dist/node-gyp-bin",
        inPorta("node_modules/.bin"),
        own.PATH,
      ),
    }),
  ).toEqual(own);
  expect(terminalEnvironment({ NODE_PATH: modules })).toEqual({});
});

it("knows the folders of Porta on Windows, however they are written", () => {
  const Path = [
    "C:\\Work\\Porta\\packages\\proxy\\node_modules\\.bin",
    "C:\\pnpm\\dist\\node-gyp-bin",
    "c:/work/porta/node_modules/.bin",
    "C:\\Work\\Porta-tools",
    "D:\\bin",
  ].join(";");
  expect(terminalEnvironment({ Path }, "C:\\Work\\Porta\\", win32)).toEqual({
    Path: "C:\\Work\\Porta-tools;D:\\bin",
  });
});
