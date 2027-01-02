/**
 * A thread whose agent works on another machine, over a real connection. The
 * other tests of the hub use a much simpler one.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { inspect } from "node:util";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  commandApproval,
  DrivenAgent,
  LinkLab,
  type Machine,
  type Turn,
} from "../../environments/__tests__/link-lab.js";
import { ThreadUnderTest } from "../../testing/hub-harness.js";
import { ThreadHub, type ThreadNews } from "../thread-hub.js";

/** How long a run waits for its machine, for the end of a stop, and for its session. */
const TIMING = { graceMs: 60, cancelMs: 30, busyMs: 20 };

let lab: LinkLab;
let agent: DrivenAgent;
let laptop: Machine;
let hub: ThreadHub;
let thread: ThreadUnderTest;
let news: ThreadNews[];

beforeEach(() => open(TIMING.graceMs));

async function open(graceMs: number): Promise<void> {
  lab = await LinkLab.open({ graceMs });
  news = [];
  agent = new DrivenAgent({ id: "codex", name: "Codex" });
  laptop = await lab.connectMachine("Laptop", [agent]);
  await startHub();
  const { thread: created } = await hub.create({
    agents: [{ environmentId: laptop.id, adapterId: "codex" }],
  });
  thread = new ThreadUnderTest(hub, created.id);
}

afterEach(close);

async function close(): Promise<void> {
  hub.stop();
  await lab.close();
}

async function startHub(): Promise<void> {
  hub = new ThreadHub({
    dataFolder: join(lab.folder, "threads"),
    agents: lab.directory,
    onNews: (item) => news.push(item),
    timing: {
      cancelMs: TIMING.cancelMs,
      refreshMs: 0,
      busyMs: TIMING.busyMs,
    },
  });
  await hub.start();
}

/** Stops Porta and starts it again. The other machine keeps running. */
async function restartPorta(beforeThreads = async () => {}): Promise<void> {
  hub.stop();
  await lab.restartServer();
  await beforeThreads();
  await startHub();
  thread = new ThreadUnderTest(hub, thread.id);
}

const run = () => thread.runs[0];

it("sends a correction across a real link without opening another turn", async () => {
  const seen: string[] = [];
  agent.steer = async (request) => {
    seen.push(request.prompt);
    return request.nativeTurnId === run().nativeTurnId;
  };
  thread.post("Start.");
  const turn = await agent.turn();
  await thread.waitFor(() => expect(run().canSteer).toBe(true));
  const correction = thread.post("Include tests.", {
    followUp: { mode: "steer", runIds: [run().id] },
  });
  await thread.waitFor(() => expect(run().messageIds).toContain(correction.id));
  expect(run().steers?.[0].started).toBeUndefined();
  turn.pickUp("not a correction on this turn");
  turn.pickUp(run().steers![0].promptId);
  await thread.waitFor(() => expect(run().steers?.[0].started).toBe(true));
  turn.finish("Done.");
  await thread.settled();
  expect(seen).toEqual(["Include tests."]);
  expect(agent.started).toHaveLength(1);
  expect(run().steers?.[0].status).toBe("accepted");
  expect(run().messageIds.filter((id) => id === correction.id)).toHaveLength(1);
});

it("keeps each pickup when it arrives before a negative receipt", async () => {
  const prompts: string[] = [];
  agent.steer = async ({ promptId }) => {
    prompts.push(promptId);
    (await agent.turn()).pickUp(promptId);
    return false;
  };
  thread.post("Start.");
  const turn = await agent.turn();
  await thread.waitFor(() => expect(run().canSteer).toBe(true));
  const ids = ["First.", "Second."].map(
    (message) =>
      thread.post(message, { followUp: { mode: "steer", runIds: [run().id] } })
        .id,
  );
  await thread.waitFor(() =>
    expect(run().steers?.map((s) => s.started)).toEqual([true, true]),
  );
  turn.finish("Done.");
  await thread.settled();
  expect(thread.runs).toHaveLength(1);
  expect(run().messageIds.slice(-2)).toEqual(ids);
  expect(run().steers?.map((s) => s.promptId)).toEqual(prompts);
});

it("retains live input identities across a new machine process without replaying the input", async () => {
  await close();
  await open(60_000);
  const steer = vi.fn(async () => true);
  agent.steer = steer;
  thread.post("Start.");
  const turn = await agent.turn();
  await thread.waitFor(() => expect(run().canSteer).toBe(true));
  thread.post("Only this once.", {
    followUp: { mode: "steer", runIds: [run().id] },
  });
  await thread.waitFor(() => expect(run().steers?.[0].status).toBe("accepted"));
  const key = run().steers?.[0].inputKey;
  expect(key).toBeTruthy();
  laptop.network.cut();
  await laptop.offline();
  await laptop.host.close();
  laptop.start([agent]);
  await comeBack();
  await thread.waitFor(() =>
    expect(agent.recovered.at(-1)?.steerKeys).toEqual([key]),
  );
  turn.finish("Done.");
  await thread.settled();
  expect(steer).toHaveBeenCalledTimes(1);
});

it("does not resend a live update after losing its receipt across the link", async () => {
  const steer = vi.fn(async () => {
    laptop.network.cut();
    return true;
  });
  agent.steer = steer;
  thread.post("Start.");
  const turn = await agent.turn();
  await thread.waitFor(() => expect(run().canSteer).toBe(true));
  thread.post("Apply just once.", {
    followUp: { mode: "steer", runIds: [run().id] },
  });
  await thread.waitFor(() => expect(run().steers?.[0].status).toBe("unknown"));
  await comeBack();
  turn.finish("Done.");
  await thread.settled();
  expect(steer).toHaveBeenCalledTimes(1);
  expect(agent.started).toHaveLength(1);
  expect(run().steers?.[0].status).toBe("unknown");
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The agent has the question, and then its machine is gone. */
async function loseMachine(): Promise<Turn> {
  thread.post("Clean up.");
  const turn = await agent.turn();
  await thread.waitFor(() => expect(run().nativeTurnId).toBeDefined());
  laptop.network.cut();
  await laptop.offline();
  return turn;
}

async function comeBack(): Promise<void> {
  laptop.network.restore();
  await laptop.online();
}

/** The agent gets its work done, whether Porta hears of it or not. */
async function finish(turn: Turn): Promise<void> {
  turn.finish("Everything is clean.");
  await thread.waitFor(() =>
    expect([...agent.sessions.values()][0].turns[0].status).toBe("completed"),
  );
}

const aborted = (turn: Turn) =>
  thread.waitFor(() => expect(turn.signal.aborted).toBe(true));

/** The human stops the agent, and nobody confirms it. */
async function stopInVain(): Promise<void> {
  await hub.cancelRun(thread.id, run().id);
  await thread.waitFor(() =>
    expect(run()).toMatchObject({
      status: "interrupted",
      error: { code: "stop_unconfirmed" },
    }),
  );
}

describe("a stop while the machine is away", () => {
  it.each([
    ["at once", 0],
    ["long after the run was given up", TIMING.graceMs * 2],
  ])("does not lose an answer that comes %s", async (_case, waitMs) => {
    const turn = await loseMachine();
    await stopInVain();
    await finish(turn);
    await pause(waitMs);
    await comeBack();
    await thread.waitFor(() => expect(run().status).toBe("completed"));
    expect(run().error).toBeUndefined();
    expect(thread.transcript).toEqual([
      "You: Clean up.",
      "Codex: Everything is clean.",
    ]);
    // Asking again would do the work twice.
    expect(() => hub.retryRun(thread.id, run().id)).toThrow();
    expect(agent.started).toHaveLength(1);
  });

  it("reaches the agent when it is back", async () => {
    const turn = await loseMachine();
    turn.write("Half");
    await stopInVain();
    expect(turn.signal.aborted).toBe(false);
    await comeBack();
    await aborted(turn);
    await thread.waitFor(() => expect(run().status).toBe("canceled"));
    expect(run().error).toBeUndefined();
    expect(thread.transcript.at(-1)).toBe("Codex: Half");
  });

  it.each(["before", "after"])(
    "is not forgotten when Porta restarts %s it gives up",
    async (moment) => {
      const turn = await loseMachine();
      if (moment === "after") await stopInVain();
      else await hub.cancelRun(thread.id, run().id);
      await restartPorta();
      expect(turn.signal.aborted).toBe(false);
      await comeBack();
      await aborted(turn);
      await thread.waitFor(() => expect(run().status).toBe("canceled"));
      expect(agent.started).toHaveLength(1);
    },
  );

  // Porta can have to wait for its threads, and lets machines in before that.
  it("reaches an agent whose machine is back before the threads", async () => {
    const turn = await loseMachine();
    await stopInVain();
    await restartPorta(comeBack);
    await aborted(turn);
    await thread.waitFor(() => expect(run().status).toBe("canceled"));
    expect(agent.started).toHaveLength(1);
  });

  it("does not lose the answer when Porta restarts either", async () => {
    const turn = await loseMachine();
    await stopInVain();
    await finish(turn);
    await restartPorta();
    await comeBack();
    await thread.waitFor(() => expect(run().status).toBe("completed"));
    expect(thread.transcript.at(-1)).toBe("Codex: Everything is clean.");
  });

  it("does not lose it when the other machine restarts", async () => {
    const turn = await loseMachine();
    await stopInVain();
    await finish(turn);
    await laptop.host.close();
    laptop.start([agent]);
    await comeBack();
    await thread.waitFor(() => expect(run().status).toBe("completed"));
    expect(thread.transcript.at(-1)).toBe("Codex: Everything is clean.");
  });

  it("can be the reason why nobody hears of the agent again", async () => {
    await loseMachine();
    await stopInVain();
    const { seq } = thread.snapshot;
    await pause(TIMING.graceMs * 2);
    expect(thread.snapshot.seq).toBe(seq);
    // The next question fails at once instead of waiting for the machine.
    await thread.ask("Are you there?");
    expect(thread.runs[1].error?.code).toBe("environment_offline");
  });

  it("holds for an agent that was removed from the thread", async () => {
    const turn = await loseMachine();
    await hub.removeParticipant(thread.id, thread.participant("codex"));
    await restartPorta();
    await comeBack();
    await aborted(turn);
    await thread.waitFor(() => expect(run().status).toBe("canceled"));
  });

  it("holds for a thread that was deleted, without keeping its words", async () => {
    const turn = await loseMachine();
    hub.delete(thread.id);
    await pause(TIMING.graceMs * 2);
    const link = lab.links.link(laptop.id);
    expect(inspect(link, { depth: 12 })).not.toContain("Clean up.");
    await comeBack();
    await aborted(turn);
  });
});

it("does not go on saying what an agent waited for while Porta was away", async () => {
  thread.post("Clean up.");
  const turn = await agent.turn();
  turn.hint("Codex is still busy in its other window.");
  await thread.waitFor(() => expect(run().hint).toBeDefined());
  hub.stop();
  await lab.links.close();
  turn.hint("");
  await restartPorta(() => laptop.online());
  await thread.waitFor(() => expect(run().hint).toBeUndefined());
  expect(run().status).toBe("running");
  turn.finish("Everything is clean.");
  await thread.settled();
});

describe("a message that waits for a session", () => {
  it.each(["isInUse", "refusal"] as const)(
    "is still there when its machine was away for a moment (%s)",
    async (how) => {
      agent.addSession({ id: "s-1" });
      const session = agent.sessions.get("s-1")!;
      if (how === "refusal") session.refusal = "session_busy";
      else session.isInUse = true;
      const { thread: created } = await hub.create({
        agents: [
          {
            environmentId: laptop.id,
            adapterId: "codex",
            nativeSessionId: "s-1",
          },
        ],
      });
      thread = new ThreadUnderTest(hub, created.id);
      thread.post("Clean up.");
      await thread.waitFor(() =>
        expect(run().hint).toContain("still working in this session"),
      );

      laptop.network.cut();
      await thread.waitFor(() =>
        expect(run()).toMatchObject({
          status: "queued",
          hint: "Laptop is offline. Codex gets this message when it is back.",
        }),
      );
      session.refusal = undefined;
      session.isInUse = false;
      await comeBack();
      (await agent.turn()).finish("Everything is clean.");
      await thread.settled();
      expect(thread.transcript).toEqual([
        "You: Clean up.",
        "Codex: Everything is clean.",
      ]);
      expect(session.turns).toHaveLength(1);
    },
  );
});

describe("a restart of Porta while the agent works", () => {
  it("is no news, because the machine needs a moment to come back", async () => {
    await close();
    await open(60_000);
    const turn = await loseMachine();
    await restartPorta();
    await comeBack();
    turn.finish("Everything is clean.");
    await thread.settled();
    expect(news).toMatchObject([
      { type: "finished", run: { status: "completed" } },
    ]);
  });

  it("is news when the machine stays away", async () => {
    await loseMachine();
    await restartPorta();
    await thread.settled();
    expect(news).toMatchObject([
      { type: "finished", run: { status: "interrupted" } },
    ]);
  });

  it("does not make new work wait for the machine", async () => {
    await close();
    await open(60_000);
    laptop.network.cut();
    await restartPorta();
    await thread.ask("Are you there?");
    expect(run().error?.code).toBe("environment_offline");
  });
});

describe("a machine that Porta does not know any more", () => {
  const errorOf = async (question: string) => {
    await thread.ask(question);
    return thread.runs.at(-1)?.error?.message;
  };

  it("can be added again, and its agent invited again", async () => {
    lab.store.remove(laptop.id);
    expect(await errorOf("Are you there?")).toBe(
      "Codex is not connected to Porta any more. To go on, remove Codex from this thread and invite it again.",
    );
    const again = await lab.connectMachine("Laptop", [agent]);
    expect(await errorOf("And now?")).toContain("not connected");

    await hub.removeParticipant(thread.id, thread.participant("codex"));
    await hub.invite(thread.id, {
      environmentId: again.id,
      adapterId: "codex",
      share: { mode: "all" },
    });
    thread.post("Clean up.");
    (await agent.turn()).finish("Everything is clean.");
    await thread.settled();
    expect(thread.transcript.at(-1)).toMatch(/: Everything is clean\.$/);
  });

  it("is back once the list of machines is repaired", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const file = join(lab.folder, "environments.json");
    const stored = readFileSync(file, "utf8");
    writeFileSync(file, "{");
    await restartPorta();
    // Nobody should invite the agent again because of this.
    expect(await errorOf("Are you there?")).toContain("Repair the file");
    expect(laptop.connected).toBe(false);

    writeFileSync(file, stored);
    await laptop.online();
    thread.post("Clean up.");
    (await agent.turn()).finish("Everything is clean.");
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe("Codex: Everything is clean.");
  });
});

it("a machine cannot answer a request for the human", async () => {
  thread.post("Clean up.");
  const turn = await agent.turn();
  void turn.ask(commandApproval("a1"));
  await thread.waitFor(() =>
    expect(thread.snapshot.approvals).toMatchObject([{ status: "pending" }]),
  );
  turn.closeApproval("a1", { optionId: "yes" });
  await thread.waitFor(() =>
    expect(thread.snapshot.approvals).toMatchObject([{ status: "allowed" }]),
  );
  expect(thread.snapshot.approvals[0].resolvedBy).toBeUndefined();
  turn.finish("Done.");
  await thread.settled();
});
