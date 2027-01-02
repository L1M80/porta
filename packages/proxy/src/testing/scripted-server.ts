/**
 * A Porta server whose agents follow a script. The web app's e2e tests run it.
 *
 * Usage: tsx src/testing/scripted-server.ts <port> <data folder>
 */

import { once } from "node:events";
import { getAllowedOrigins } from "../origins.js";
import { discovery } from "../routing.js";
import { createPortaServer } from "../server.js";
import {
  isBid,
  ScriptedAdapter,
  type AgentScript,
} from "./scripted-adapter.js";

/** Porta offers the turn, and nobody waits for an answer. */
const isOffer = (prompt: string) => prompt.includes("reply only with [pass]");
const PASS = "[pass]";

const waiting = new Map<string, (text: string, promptId: string) => void>();
const codexScript: AgentScript = async ({
  tools,
  nativeTurnId,
  request: { images = [] },
  prompt,
  pickUp,
  write,
  activity,
  ask,
  signal,
}) => {
  const says = (text: string) => prompt.includes(text);
  if (
    says("Build an eviction policy") &&
    !says("Design and test eviction") &&
    tools
  ) {
    await tools.call("goal_set", { goal: "Design and test eviction" });
    return "I will check the policy and its tests.";
  }
  if (says("Design and test eviction") && tools) {
    const { tasks, currentTask } = JSON.parse(
      await tools.call("tasks_read", {}),
    );
    if (!tasks) {
      const [first] = JSON.parse(
        await tools.call("tasks_plan", {
          tasks: [
            { key: "policy", title: "Choose a policy" },
            { key: "test", title: "Exercise eviction", dependsOn: ["policy"] },
          ],
        }),
      );
      await tools.call("tasks_claim", first);
      return "Selected LRU.\nGoal: ready";
    }
    return currentTask
      ? "Tested removal order.\nGoal: ready"
      : "LRU tested.\nGoal: ready";
  }
  if (says("Work toward the user's goal now") && says("Cover a full cache"))
    return "Added a full-cache test.\nGoal: ready";

  if (isBid(prompt))
    return says("Start the cache patch")
      ? "Confidence: 0.95"
      : "Confidence: 0.2";
  if (isOffer(prompt)) return PASS;
  if (images.length > 0) {
    return `I see: ${images.map(({ mimeType }) => mimeType).join(", ")}`;
  }
  if (says("Review cache eviction")) {
    activity("lookup", {
      kind: "command",
      status: "done",
      command: "git diff -- src/cache.ts",
      output: "Changed eviction to LRU.",
      exitCode: 0,
    });
    activity("checker", {
      kind: "subagent",
      action: "invoke",
      title: "Verify eviction",
      status: "done",
      agents: [
        {
          role: "Tester",
          typeName: "worker",
          id: "worker-1",
          status: "done",
          details: [
            { label: "Report", text: "Eviction check passed.", isResult: true },
          ],
        },
      ],
    });
    activity("update", {
      kind: "file_change",
      status: "done",
      path: "src/cache.ts",
      description: "Evict the least recently used entry",
      diff: [
        { type: "remove", text: "cache.clear()" },
        { type: "add", text: "cache.evictOldest()" },
      ],
    });
    return "The cache now evicts the least recently used entry.";
  }
  if (says("Who invalidates it?")) {
    return "> Who invalidates it?\n\nEach entry stores a version, so a stale one is never used.";
  }
  if (says("Start the cache patch")) {
    activity("intro", {
      kind: "agent_message",
      status: "done",
      text: "Checking the cache without the GUI.",
    });
    return new Promise<string>((resolve) => {
      waiting.set(nativeTurnId, (text, promptId) => {
        pickUp(promptId);
        resolve(text);
      });
      signal.addEventListener("abort", () => {
        waiting.delete(nativeTurnId);
        resolve("");
      });
    });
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
  if (says("Is the cache tested?")) {
    return "Yes, there are two tests.";
  }
  if (says("Refactor everything")) {
    write("Working on it");
    await once(signal, "abort");
  }
  return "Put a small cache in front of the store.";
};

const claudeScript: AgentScript = ({ prompt }) => {
  if (
    prompt.includes("Design and test eviction") &&
    prompt.includes("Independently check")
  )
    return "Verified eviction order.\nGoal: verified";
  if (
    prompt.includes("Independently check") &&
    prompt.includes("Added a full-cache test.")
  )
    return "Full-cache test passed.\nGoal: verified";
  if (isBid(prompt)) return "Confidence: 0.9";
  if (prompt.includes("Checking the cache without the GUI."))
    return "I can check the tests while the patch is in progress.";
  if (
    prompt.includes("Work toward the user's goal now") &&
    prompt.includes("Cover a full cache")
  )
    return "A full cache needs an eviction check. @codex please test it.\nGoal: continue";
  // It has read the question before, so only its turn is in here.
  if (prompt.includes("You want to speak most")) return "It has no limit.";
  if (isOffer(prompt)) {
    return prompt.includes("two tests")
      ? "Neither of them covers a full cache."
      : PASS;
  }
  return prompt.includes("stores a version")
    ? "That settles it."
    : "> a small cache\n\nWho invalidates it?\n\n@codex Please answer.";
};

const [port, dataFolder] = process.argv.slice(2);
const project = { cwd: "/work/porta", turns: [] };

const codex = new ScriptedAdapter({
  id: "codex",
  name: "Codex",
  script: codexScript,
});
codex.steer = async ({ nativeTurnId, context, prompt, promptId }) => {
  const finish = waiting.get(nativeTurnId);
  if (!finish) return false;
  if (context?.includes("Include cache tests")) return true;
  waiting.delete(nativeTurnId);
  finish(
    [context, prompt].some((text) => text?.includes("Test eviction too"))
      ? "Added the patch and an eviction test."
      : "No eviction test.",
    promptId,
  );
  return true;
};
const claude = new ScriptedAdapter({
  id: "claude-code",
  name: "Claude Code",
  script: claudeScript,
});
for (const adapter of [codex, claude]) {
  for (const model of adapter.currentModels.models)
    model.efforts = [{ level: "low" }, { level: "high" }];
}
codex.capabilities.accessLevels.push({
  level: "auto",
  name: "Approve for me",
  description: "Review actions automatically",
});
claude.capabilities.accessLevels.push({
  level: "auto",
  name: "Auto",
  description: "Review actions automatically",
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
