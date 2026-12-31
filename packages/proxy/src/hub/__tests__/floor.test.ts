import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gate, HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import {
  isBid,
  ScriptedAdapter,
  type AgentScript,
} from "../../testing/scripted-adapter.js";
import type { HubTiming, ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let thread: ThreadUnderTest;
let first: ScriptedAdapter;
let second: ScriptedAdapter;
let third: ScriptedAdapter;
let to: string[];

beforeEach(() => {
  lab = new HubLab();
  [first, second, third] = ["alpha", "beta", "gamma"].map(
    (id) => new ScriptedAdapter({ id, name: id }),
  );
});
afterEach(() => lab.dispose());

async function setup(
  agents = [second, first],
  timing: Partial<HubTiming> = {},
) {
  ({ hub } = await lab.start({ local: agents }, lab.folder, timing));
  const created = await hub.create({
    agents: agents.map(({ id }) => ({
      adapterId: id,
      environmentId: "local",
      access: "edit",
      driver: id === first.id,
    })),
  });
  thread = new ThreadUnderTest(hub, created.thread.id);
  to = agents.map(({ id }) => thread.participant(id));
}

const withBid =
  (confidence: number, reply: AgentScript): AgentScript =>
  (tools) =>
    isBid(tools.prompt) ? "Confidence: " + confidence : reply(tools);

const answers = () => thread.runs.filter((r) => !r.bid);

describe("the floor for Everyone", () => {
  it("bids concurrently once, then lets every recipient speak, even below the volunteer threshold", async () => {
    await setup([first, second, third]);
    const bids = gate();
    const order: string[] = [];
    for (const [agent, score] of [
      [first, 0],
      [second, 0.5],
      [third, 0.95],
    ] as const) {
      agent.script = async ({ prompt }) => {
        if (isBid(prompt)) {
          await bids.opened;
          return "Confidence: " + score;
        }
        order.push(agent.id);
        return "reply of " + agent.id;
      };
    }
    thread.post("A question for all", { to });
    await thread.waitFor(() =>
      expect([first, second, third].every((a) => a.started.length === 1)).toBe(
        true,
      ),
    );
    expect(order).toEqual([]);
    for (const a of [first, second, third]) {
      expect(a.started[0]).toMatchObject({ access: "ask", unasked: true });
      expect(a.prompts[0]).toContain("A question for all");
      expect(a.prompts[0]).not.toContain("could not deliver");
    }
    bids.open();
    await thread.settled();
    expect(order).toEqual(["gamma", "beta", "alpha"]);
    expect(first.prompts[1]).toContain("reply of beta");
    expect(first.prompts[1]).toContain("reply of gamma");
    expect(first.prompts[1]).not.toContain("could not deliver");
    expect(first.started[1].access).toBe("edit");
    expect(third.started[1].access).toBe("ask");
    expect(thread.runs).toHaveLength(6);
    expect(thread.transcript).toHaveLength(4);
    expect(answers().every((r) => !r.automatic && !r.optional)).toBe(true);
  });

  it.each(["public update", "delegation", "silence"] as const)(
    "passes on %s, without losing the worker, leaking drafts, or requiring a subagent",
    async (kind) => {
      await setup(undefined, kind === "silence" ? { floorMs: 150 } : {});
      const publish = gate(),
        complete = gate();
      const steer = vi.fn(async () => true);
      first.steer = steer;
      first.script = withBid(0.9, async ({ write, activity }) => {
        write("Draft only");
        activity("private", {
          kind: "agent_message",
          text: "",
          reasoning: "Not public",
          status: "done",
        });
        activity("plan", {
          kind: "agent_message",
          text: "Not public",
          plan: "Not public",
          status: "done",
        });
        await publish.opened;
        if (kind === "public update") {
          const item = {
            kind: "agent_message",
            text: "Reading the cache.",
            reasoning: "Not public",
            status: "done",
          } as const;
          activity("a", item);
          activity("a", item);
        } else if (kind === "delegation") {
          activity("s", {
            kind: "subagent",
            action: "invoke",
            title: "Task",
            agents: [
              {
                role: "worker",
                typeName: "worker",
                details: [{ label: "Task", text: "Not public" }],
              },
            ],
          });
        }
        await complete.opened;
        return "Done.";
      });
      second.script = withBid(0.2, () => "Review.");
      thread.post("Implement this", { to });
      await thread.waitFor(() => expect(first.started).toHaveLength(2));
      expect(second.started).toHaveLength(1);
      publish.open();
      await thread.waitFor(() =>
        expect(thread.transcript).toContain("beta: Review."),
      );
      expect(second.prompts[1]).not.toMatch(/Draft only|Not public/);
      expect(second.prompts[1]).toContain("Implement this");
      const progress = thread.snapshot.messages.filter((m) => m.progress);
      if (kind === "public update") {
        expect(progress).toHaveLength(1);
        expect(second.prompts[1]).toContain("Reading the cache.");
        expect(
          answers().find((r) => r.role === "reviewer")?.messageIds,
        ).toContain(progress[0].id);
      } else expect(progress).toHaveLength(0);
      const active = answers().find((r) => r.role === "driver")!;
      expect(active.status).toBe("running");
      thread.post("Test it too", {
        to: [active.participantId],
        followUp: { mode: "steer", runIds: [active.id] },
      });
      await thread.waitFor(() =>
        expect(
          answers().find((r) => r.id === active.id)?.steers?.[0]?.status,
        ).toBe("accepted"),
      );
      expect(steer).toHaveBeenCalledTimes(1);
      complete.open();
      await thread.settled();
      expect(answers()).toHaveLength(2);
      expect(thread.transcript.at(-1)).toBe("alpha: Done.");
    },
  );

  it("never holds an independent parallel request for bids or another agent", async () => {
    await setup();
    const done = gate();
    first.script = async () => {
      await done.opened;
      return "End";
    };
    second.script = () => "Here";
    thread.post("Independent answers", { to, parallel: true });
    await thread.waitFor(() =>
      expect(thread.transcript).toContain("beta: Here"),
    );
    expect(thread.runs).toHaveLength(2);
    expect(thread.runs.some((r) => r.bid)).toBe(false);
    done.open();
    await thread.settled();
  });

  it("lets a missing or timed-out vote go last without canceling the requested answer", async () => {
    await setup([first, second, third], { bidMs: 150 });
    const speaking: string[] = [];
    first.script = async ({ prompt, signal }) => {
      if (isBid(prompt)) {
        await new Promise((r) =>
          signal.addEventListener("abort", r, { once: true }),
        );
        return "Canceled vote";
      }
      speaking.push("first");
      return "First";
    };
    second.script = withBid(0, () => {
      speaking.push("second");
      return "Second";
    });
    third.script = ({ prompt }) => {
      if (isBid(prompt)) throw new Error("No vote");
      speaking.push("third");
      return "Third";
    };
    thread.post("Take turns", { to });
    await thread.settled();
    expect(speaking[0]).toBe("second");
    expect(answers().map((r) => r.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect(thread.runs.some((r) => r.bid && r.status === "canceled")).toBe(
      true,
    );
    expect(thread.transcript).toHaveLength(4);
  });

  it("retains a correction received while the order is undecided", async () => {
    await setup();
    const voting = gate();
    first.script = async ({ prompt }) => {
      if (!isBid(prompt)) return "Updated";
      await voting.opened;
      return "Confidence: 0.95";
    };
    second.script = withBid(0.25, () => "Read.");
    thread.post("Original", { to });
    await thread.waitFor(() => expect(first.started).toHaveLength(1));
    thread.post("Correction", { to: [thread.participant("alpha")] });
    voting.open();
    await thread.settled();
    expect(first.started).toHaveLength(2);
    expect(first.prompts[1]).toContain("Original");
    expect(first.prompts[1]).toContain("Correction");
    expect(first.prompts[1]).toContain("Address every request");
    expect(first.prompts[1]).not.toContain("could not deliver");
  });

  it("does not make a second round of bids to deliver live follow-ups", async () => {
    await setup();
    const done = gate();
    first.steer = vi.fn(async () => true);
    first.script = async () => {
      await done.opened;
      return "Done.";
    };
    second.script = () => "On it";
    thread.post("@alpha start");
    await thread.waitFor(() => expect(answers()[0].canSteer).toBe(true));
    thread.post("This too", {
      to,
      followUp: { mode: "steer", runIds: [answers()[0].id] },
    });
    await thread.waitFor(() =>
      expect(thread.transcript).toContain("beta: On it"),
    );
    expect(first.steer).toHaveBeenCalledTimes(1);
    expect(thread.runs).toHaveLength(2);
    done.open();
    await thread.settled();
  });

  it("does not restart a stopped or removed speaker when the floor opens", async () => {
    await setup([first, second, third]);
    const done = gate();
    first.script = withBid(0.9, async () => {
      await done.opened;
      return "Done.";
    });
    second.script = third.script = withBid(0.1, () => "Unexpected");
    thread.post("Start", { to });
    await thread.waitFor(() => expect(first.started).toHaveLength(2));
    await hub.cancelRun(thread.id, answers()[1].id);
    await hub.removeParticipant(thread.id, to[2]);
    done.open();
    await thread.settled();
    expect(second.started).toHaveLength(1);
    expect(third.started).toHaveLength(1);
  });

  it("cancels a speaker during voting without starting their pending answer", async () => {
    await setup();
    first.script = async ({ prompt, signal }) => {
      if (isBid(prompt))
        await new Promise((resolve) =>
          signal.addEventListener("abort", resolve, { once: true }),
        );
      return "Unexpected";
    };
    second.script = withBid(0.5, () => "Only reply");
    thread.post("Ask both", { to });
    await thread.waitFor(() => expect(first.started).toHaveLength(1));
    const vote = thread.runs.find((r) => r.bid && r.participantId === to[1])!;
    await hub.cancelRun(thread.id, vote.id);
    await thread.settled();
    expect(
      thread.runs.filter((r) => r.participantId === to[1]).map((r) => r.status),
    ).toEqual(["canceled", "canceled"]);
    expect(thread.transcript).toEqual(["You: Ask both", "beta: Only reply"]);
    expect(first.started).toHaveLength(1);
  });

  it("does not replay a queued speaker after the proxy restarts", async () => {
    await setup();
    const done = gate();
    first.script = withBid(1, async () => {
      await done.opened;
      return "Finished";
    });
    second.script = withBid(0, () => "Unexpected");
    thread.post("Work", { to });
    await thread.waitFor(() => expect(first.started).toHaveLength(2));
    hub.stop();
    const restored = await lab.start({ local: [first, second] });
    const view = new ThreadUnderTest(restored.hub, thread.id);
    done.open();
    await view.settled();
    expect(second.started).toHaveLength(1);
    expect(
      view.runs.find((r) => !r.bid && r.participantId === to[0])?.error?.code,
    ).toBe("server_stopped");
    expect(view.transcript).toEqual(["You: Work", "alpha: Finished"]);
  });

  it("does not turn a progress mention into an extra handoff", async () => {
    await setup();
    first.script = withBid(1, ({ activity }) => {
      activity("intro", {
        kind: "agent_message",
        status: "done",
        text: "Checking with @beta.",
      });
      return "Done";
    });
    second.script = withBid(0, () => "My response");
    hub.discuss(thread.id, { action: "start", maxTurns: 3 });
    thread.post("Both", { to });
    await thread.settled();
    expect(thread.snapshot.messages.find((m) => m.progress)?.to).toEqual([]);
    expect(answers()).toHaveLength(2);
    expect(thread.snapshot.thread.discussion?.waiting).toEqual([]);
  });

  it("does not start bids on Driver progress but still lets the user call a Reviewer", async () => {
    await setup([first, second, third]);
    const done = gate();
    first.script = async ({ activity }) => {
      activity("intro", {
        kind: "agent_message",
        text: "I am working.",
        status: "done",
      });
      await done.opened;
      return "Finished.";
    };
    second.script = withBid(0.9, () => "I checked.");
    third.script = withBid(0.4, () => "Should not get a turn.");
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 2 });
    thread.post("Choose and act", { to: [] });
    await thread.waitFor(() =>
      expect(thread.transcript).toContain("alpha: I am working."),
    );
    expect(thread.runs).toHaveLength(1);
    thread.post("@beta Check in parallel.");
    await thread.waitFor(() =>
      expect(thread.transcript).toContain("beta: I checked."),
    );
    expect(second.prompts.some((p) => p.includes("I am working."))).toBe(true);
    expect(answers().find((r) => r.role === "driver")?.status).toBe("running");
    done.open();
    await thread.settled();
    expect(answers()).toHaveLength(2);
    expect(second.started).toHaveLength(1);
    expect(third.started).toHaveLength(0);
    expect(thread.snapshot.thread.discussion?.turnsUsed).toBe(1);
  });
});
