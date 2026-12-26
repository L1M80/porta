import { describe, expect, it } from "vitest";
import type { AgentAdapter } from "../../adapters/types.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import { EnvironmentDirectory } from "../directory.js";

const directoryOf = (...adapters: AgentAdapter[]) =>
  new EnvironmentDirectory({ name: "Desktop", adapters, statusMs: 20 });

describe("EnvironmentDirectory", () => {
  it("shows this machine and what its agents can do", async () => {
    const claude = new ScriptedAdapter({ id: "claude", name: "Claude" });
    claude.currentStatus = {
      state: "unavailable",
      detail: "Claude is not installed.",
    };
    expect(await directoryOf(claude).list()).toEqual([
      {
        id: "local",
        name: "Desktop",
        kind: "local",
        connected: true,
        agents: [
          {
            adapterId: "claude",
            name: "Claude",
            handle: "claude",
            capabilities: claude.capabilities,
            state: "unavailable",
            detail: "Claude is not installed.",
          },
        ],
      },
    ]);
  });

  it("does not wait for an agent that is slow or broken", async () => {
    const slow = new ScriptedAdapter({ id: "slow", name: "Slow" });
    slow.status = () => new Promise(() => {});
    const broken = new ScriptedAdapter({ id: "broken", name: "Broken" });
    broken.status = () => Promise.reject(new Error("It broke."));
    const fine = new ScriptedAdapter({ id: "fine", name: "Fine" });

    const [{ agents }] = await directoryOf(slow, broken, fine).list();
    expect(agents.map(({ state, detail }) => [state, detail])).toEqual([
      ["unavailable", "Slow did not answer in time."],
      ["unavailable", "It broke."],
      ["ready", undefined],
    ]);
  });

  it("knows only the agents that exist", () => {
    const local = new ScriptedAdapter();
    const directory = directoryOf(local);
    const find = (environmentId: string, adapterId: string) =>
      directory.find({ environmentId, adapterId });
    expect(find("local", "scripted")).toBe(local);
    expect(find("local", "codex")).toBeUndefined();
    expect(find("env_0000000000000000", "scripted")).toBeUndefined();
    expect(directory.environmentName("local")).toBe("Desktop");
    expect(directory.environmentName("env_0000000000000000")).toBeUndefined();
  });
});
