import { describeAdapterContract } from "../../testing/adapter-contract.js";
import { playBehaviors, type AgentBehavior } from "../../testing/behavior.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import { wholePrompt } from "../types.js";

describeAdapterContract("Scripted", async () => {
  const queue: AgentBehavior[] = [];
  const adapter = new ScriptedAdapter({ script: playBehaviors(queue) });
  return {
    adapter,
    cwd: "/work/porta",
    next: (behavior) => queue.push(behavior),
    prompts: () =>
      adapter.started
        .filter(
          (request) =>
            !request.nativeSessionId ||
            adapter.sessions.has(request.nativeSessionId),
        )
        .map(wholePrompt),
    images: () => adapter.started.flatMap(({ images = [] }) => images),
    restart: async () => adapter,
    dispose: () => adapter.close(),
  };
});
