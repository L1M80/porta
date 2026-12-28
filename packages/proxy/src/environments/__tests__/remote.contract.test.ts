import { wholePrompt } from "../../adapters/types.js";
import { describeAdapterContract } from "../../testing/adapter-contract.js";
import { playBehaviors, type AgentBehavior } from "../../testing/behavior.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import { LinkLab } from "./link-lab.js";

describeAdapterContract("Remote", async () => {
  const queue: AgentBehavior[] = [];
  const agent = new ScriptedAdapter({ script: playBehaviors(queue) });
  const lab = await LinkLab.open();
  const laptop = await lab.connectMachine("Laptop", [agent]);
  return {
    adapter: laptop.agent("scripted"),
    cwd: "/work/porta",
    next: (behavior) => queue.push(behavior),
    prompts: () =>
      agent.started
        .filter(({ nativeSessionId: id }) => !id || agent.sessions.has(id))
        .map(wholePrompt),
    images: () => agent.started.flatMap(({ images = [] }) => images),
    restart: async () => {
      await lab.restartServer();
      await laptop.online();
      return laptop.agent("scripted");
    },
    dispose: () => lab.close(),
  };
});
