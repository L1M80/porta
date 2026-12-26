import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAdapter } from "../../adapters/types.js";
import { RunRecorder } from "../../testing/adapter-contract.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import { DrivenAgent, LinkLab, runRequest, waitFor } from "./link-lab.js";

describe("EnvironmentDirectory", () => {
  let lab: LinkLab;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    await lab.close();
    vi.restoreAllMocks();
  });

  describe("with the same session ID on every machine", () => {
    const nativeSessionId = "11111111-2222-4333-8444-555555555555";
    const project = "/work/porta";

    const codexWith = (answer: string) => {
      const agent = new ScriptedAdapter({
        id: "codex",
        name: "Codex",
        script: () => `${answer} again`,
      });
      agent.addSession({
        id: nativeSessionId,
        title: `Session on the ${answer}`,
        cwd: project,
        turns: [{ prompt: "Where are you?", answer }],
      });
      return agent;
    };

    const open = async () => {
      const agents = {
        desktop: codexWith("desktop"),
        laptop: codexWith("laptop"),
        tower: codexWith("tower"),
      };
      lab = await LinkLab.open({}, [agents.desktop]);
      const laptop = await lab.connectMachine("Laptop", [agents.laptop]);
      const tower = await lab.connectMachine("Tower", [agents.tower]);
      const reach = (environmentId: string): AgentAdapter =>
        lab.directory.find({ environmentId, adapterId: "codex" })!;
      return {
        agents,
        adapters: {
          desktop: reach("local"),
          laptop: reach(laptop.id),
          tower: reach(tower.id),
        },
      };
    };

    it("lists and reads each session where it is", async () => {
      const { adapters } = await open();
      for (const [machine, adapter] of Object.entries(adapters)) {
        const { sessions } = await adapter.listSessions({ project, limit: 10 });
        expect(sessions.map(({ title }) => title)).toEqual([
          `Session on the ${machine}`,
        ]);
        const found = await adapter.listSessions({ text: machine, limit: 10 });
        expect(found.sessions).toHaveLength(1);
        const history = await adapter.readSession(nativeSessionId, {
          limit: 10,
        });
        expect(history!.turns.map((turn) => turn.answer)).toEqual([machine]);
      }
      const { sessions } = await adapters.laptop.listSessions({
        text: "tower",
        limit: 10,
      });
      expect(sessions).toEqual([]);
    });

    it("runs only the agent on the chosen machine", async () => {
      const { agents, adapters } = await open();
      const before = await adapters.tower.readSession(nativeSessionId, {
        limit: 10,
      });
      const recorder = new RunRecorder();
      adapters.laptop.startRun(
        runRequest({ nativeSessionId }),
        recorder.listener,
      );

      expect((await recorder.result()).text).toBe("laptop again");
      expect(agents.laptop.started).toHaveLength(1);
      expect(agents.tower.started).toEqual([]);
      expect(agents.desktop.started).toEqual([]);
      const after = await adapters.laptop.readSession(nativeSessionId, {
        limit: 10,
      });
      expect(after!.turns).toHaveLength(2);
      expect(
        await adapters.tower.readSession(nativeSessionId, { limit: 10 }),
      ).toEqual(before);
    });

    it("answers the request of the right machine", async () => {
      const request = runRequest({ nativeSessionId });
      const laptop = new DrivenAgent({ id: "codex" });
      const tower = new DrivenAgent({ id: "codex" });
      lab = await LinkLab.open();
      const runs = [];
      for (const [name, agent] of Object.entries({ laptop, tower })) {
        agent.addSession({ id: nativeSessionId });
        const machine = await lab.connectMachine(name, [agent]);
        const recorder = new RunRecorder();
        // The IDs of run and approval are the same on purpose, too.
        const run = machine.agent("codex").startRun(request, recorder.listener);
        const turn = await agent.turn();
        const answer = turn.ask({
          id: "1",
          kind: "command",
          title: "Run?",
          options: [],
        });
        await recorder.approval();
        runs.push({ run, recorder, turn, answer });
      }
      const [first, second] = runs;
      await second.run.respond("1", { optionId: "yes" });
      expect(await second.answer).toEqual({ optionId: "yes" });
      second.turn.finish("Done on the tower.");
      expect((await second.recorder.result()).text).toBe("Done on the tower.");

      expect(first.recorder.of("finished")).toEqual([]);
      await first.run.respond("1", { optionId: "no" });
      expect(await first.answer).toEqual({ optionId: "no" });
    });
  });

  describe("list", () => {
    it("shows this machine first and what an absent one offered", async () => {
      const agent = new ScriptedAdapter({ id: "codex", name: "Codex" });
      agent.currentStatus = { state: "ready", version: "2.0.0" };
      const local = new ScriptedAdapter({ id: "claude", name: "Claude" });
      local.currentStatus = {
        state: "unavailable",
        detail: "Claude is not installed.",
      };
      lab = await LinkLab.open({}, [local]);
      const laptop = await lab.connectMachine("Laptop", [agent]);
      const fresh = await lab.addMachine("Tower");

      const codex = {
        adapterId: "codex",
        name: "Codex",
        handle: "codex",
        capabilities: agent.capabilities,
      };
      const environments = await lab.directory.list();
      expect(environments).toEqual([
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
              capabilities: local.capabilities,
              state: "unavailable",
              detail: "Claude is not installed.",
            },
          ],
        },
        {
          id: laptop.id,
          name: "Laptop",
          kind: "remote",
          connected: true,
          agents: [{ ...codex, state: "ready", version: "2.0.0" }],
        },
        {
          id: fresh.id,
          name: "Tower",
          kind: "remote",
          connected: false,
          agents: [],
        },
      ]);

      await laptop.host.close();
      await laptop.offline();
      const away = {
        id: laptop.id,
        name: "Laptop",
        kind: "remote",
        connected: false,
        agents: [
          {
            ...codex,
            state: "unavailable",
            detail: expect.stringContaining("Laptop is offline"),
          },
        ],
      };
      expect((await lab.directory.list())[1]).toEqual(away);
      // The next server knows it, too, before the machine is back.
      await lab.restartServer();
      expect((await lab.directory.list())[1]).toEqual(away);
      expect(laptop.agent("codex").name).toBe("Codex");
    });

    it("names the agents that a machine leaves out", async () => {
      lab = await LinkLab.open();
      const agents = [new ScriptedAdapter()];
      const laptop = await lab.connectMachine("Laptop", agents);
      const leftOut = async () => (await lab.directory.list())[1].agentsOff;
      expect(await leftOut()).toBeUndefined();

      await laptop.host.close();
      await laptop.offline();
      laptop.agentsOff = [{ adapterId: "codex", name: "Codex" }];
      laptop.start(agents);
      await laptop.online();
      expect(await leftOut()).toEqual(laptop.agentsOff);
    });

    it("does not wait for an agent that is slow or broken", async () => {
      const slow = new ScriptedAdapter({ id: "slow", name: "Slow" });
      slow.status = () => new Promise(() => {});
      const broken = new ScriptedAdapter({ id: "broken", name: "Broken" });
      broken.status = () => Promise.reject(new Error("It broke."));
      const fine = new ScriptedAdapter({ id: "fine", name: "Fine" });
      lab = await LinkLab.open({}, [slow, broken, fine]);
      await lab.connectMachine("Laptop", [slow, broken, fine]);

      for (const { agents } of await lab.directory.list()) {
        expect(agents.map(({ state, detail }) => [state, detail])).toEqual([
          ["unavailable", "Slow did not answer in time."],
          ["unavailable", "It broke."],
          ["ready", undefined],
        ]);
      }
    });
  });

  it("forgets a machine that is removed", async () => {
    lab = await LinkLab.open();
    const laptop = await lab.connectMachine("Laptop", [new DrivenAgent()]);
    const recorder = new RunRecorder();
    laptop.agent("scripted").startRun(runRequest(), recorder.listener);
    expect(lab.directory.environmentName(laptop.id)).toBe("Laptop");

    lab.store.remove(laptop.id);
    expect((await recorder.result()).status).toBe("interrupted");
    const ref = { environmentId: laptop.id, adapterId: "scripted" };
    expect(lab.directory.find(ref)).toBeUndefined();
    expect(lab.directory.environmentName(laptop.id)).toBeUndefined();
    expect(await lab.directory.list()).toHaveLength(1);
    await waitFor(() => expect(laptop.gaveUp).toHaveLength(1));
  });

  it("knows only the agents that exist", async () => {
    const local = new ScriptedAdapter();
    lab = await LinkLab.open({}, [local]);
    const laptop = await lab.connectMachine("Laptop", []);
    const find = (environmentId: string, adapterId: string) =>
      lab.directory.find({ environmentId, adapterId });
    expect(find("local", "scripted")).toBe(local);
    expect(find("local", "codex")).toBeUndefined();
    expect(find(laptop.id, "scripted")).toBeUndefined();
    expect(find("env_0000000000000000", "scripted")).toBeUndefined();
    expect(lab.directory.environmentName("local")).toBe("Desktop");
  });

  it("follows what a machine offers after its program changed", async () => {
    lab = await LinkLab.open();
    const codex = new DrivenAgent({ id: "codex", name: "Codex" });
    const laptop = await lab.connectMachine("Laptop", [codex]);
    const recorder = new RunRecorder();
    laptop.agent("codex").startRun(runRequest(), recorder.listener);
    await laptop.host.close();
    await laptop.offline();
    laptop.start([new ScriptedAdapter({ id: "claude", name: "Claude" })]);

    expect(await recorder.result()).toMatchObject({
      status: "interrupted",
      error: {
        code: "agent_unavailable",
        message: expect.stringContaining(
          "Laptop does not offer Codex any more",
        ),
      },
    });
    expect((await laptop.agent("claude").status()).state).toBe("ready");
    expect(() => laptop.agent("codex")).toThrow();
  });

  it("reports a machine when its agents can be used", async () => {
    lab = await LinkLab.open();
    const seen: string[] = [];
    const states: Promise<{ state: string }>[] = [];
    const unsubscribe = lab.directory.onConnected((environmentId) => {
      seen.push(environmentId);
      const adapter = lab.directory.find({
        environmentId,
        adapterId: "scripted",
      })!;
      states.push(adapter.status());
    });
    const laptop = await lab.connectMachine("Laptop", [new ScriptedAdapter()]);
    expect(seen).toEqual([laptop.id]);
    expect((await states[0]).state).toBe("ready");

    unsubscribe();
    laptop.network.cut();
    await laptop.offline();
    laptop.network.restore();
    await laptop.online();
    expect(seen).toEqual([laptop.id]);
  });

  it("reports the machines that are connected already", async () => {
    lab = await LinkLab.open();
    const laptop = await lab.connectMachine("Laptop", []);
    const tower = await lab.connectMachine("Tower", []);
    await lab.addMachine("Desktop");
    const seen = vi.fn();
    lab.directory.onConnected(seen);
    expect(seen.mock.calls).toEqual([[laptop.id], [tower.id]]);
  });

  it("keeps a connected machine when the list cannot be read any more", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    lab = await LinkLab.open();
    const laptop = await lab.connectMachine("Laptop", [new ScriptedAdapter()]);
    expect(lab.directory.problem).toBeUndefined();
    writeFileSync(join(lab.folder, "environments.json"), "{");
    expect((await lab.directory.list())[1]).toMatchObject({
      name: "Laptop",
      connected: true,
      agents: [{ state: "ready" }],
    });
    expect(lab.directory.problem).toContain("Repair the file");
    expect(laptop.connected).toBe(true);
  });

  it("closes its own agents and leaves the others alone", async () => {
    const local = new DrivenAgent();
    const remote = new DrivenAgent();
    lab = await LinkLab.open({}, [local]);
    const laptop = await lab.connectMachine("Laptop", [remote]);
    const recorders = [local, laptop.agent("scripted")].map((agent) => {
      const recorder = new RunRecorder();
      agent.startRun(runRequest(), recorder.listener);
      return recorder;
    });
    const turns = await Promise.all([local.turn(), remote.turn()]);
    await lab.directory.close();

    expect((await recorders[0].result()).status).toBe("canceled");
    expect(await recorders[1].result()).toMatchObject({
      status: "interrupted",
      error: { code: "server_stopped" },
    });
    expect(turns.map((turn) => turn.signal.aborted)).toEqual([true, false]);
    expect(laptop.connected).toBe(false);
  });
});
