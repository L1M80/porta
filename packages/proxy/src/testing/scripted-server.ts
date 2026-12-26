/**
 * A Porta server whose agents follow a script. The web app's e2e tests run it.
 *
 * Usage: tsx src/testing/scripted-server.ts <port> <data folder>
 */

import { once } from "node:events";
import { getAllowedOrigins } from "../origins.js";
import { discovery } from "../routing.js";
import { createPortaServer } from "../server.js";
import { ScriptedAdapter, type AgentScript } from "./scripted-adapter.js";

const codexScript: AgentScript = async ({
  request: { images = [] },
  prompt,
  write,
  activity,
  ask,
  signal,
}) => {
  const says = (text: string) => prompt.includes(text);

  if (images.length > 0) {
    return `I see: ${images.map(({ mimeType }) => mimeType).join(", ")}`;
  }
  if (says("Run the tests")) {
    const command = "pnpm test";
    const answer = await ask({
      id: "run-tests",
      kind: "command",
      title: "Run this command?",
      subject: command,
      options: [
        { id: "allow", intent: "allow", label: "Allow" },
        { id: "deny", intent: "deny", label: "Deny" },
      ],
    });
    if (!("optionId" in answer) || answer.optionId !== "allow")
      return "Not run.";
    activity("tests", {
      kind: "command",
      command,
      output: "12 passed",
      status: "done",
    });
    return "All 12 tests pass.";
  }
  if (says("Refactor everything")) {
    write("Working on it");
    await once(signal, "abort");
  }
  return "Put a small cache in front of the store.";
};

const claudeScript: AgentScript = () =>
  "> a small cache\n\nWho invalidates it?\n\n@codex Please answer.";

const [port, dataFolder] = process.argv.slice(2);
const project = { cwd: "/work/porta", turns: [] };

const codex = new ScriptedAdapter({
  id: "codex",
  name: "Codex",
  script: codexScript,
});
const claude = new ScriptedAdapter({
  id: "claude-code",
  name: "Claude Code",
  script: claudeScript,
});
codex.addSession({ ...project, id: "s-1", title: "Fix the reconnect test" });
claude.addSession({ ...project, id: "s-1", title: "Explain the discovery" });

// An Antigravity that runs on this computer is not part of the test.
discovery.getInstances = () => Promise.resolve([]);

const server = createPortaServer({
  host: "127.0.0.1",
  port: Number(port),
  dataFolder,
  name: "desktop",
  adapters: [codex, claude],
  allowedOrigins: getAllowedOrigins(),
  allowedHosts: [],
  accessToken: undefined,
});
await server.listen();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void server.close().then(() => process.exit(0)));
}
