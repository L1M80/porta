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

describe("the floor for Volunteers", () => {
  it("takes one ballot and waits for each final answer, not an update, delegation or timer", async () => {
    await setup([first, second, third], { floorMs: 20 });
    const finish = gate();
    first.script = withBid(0.1, () => "One more thing");
    second.script = withBid(0, () => "Not invited");
    third.script = withBid(0.9, async ({ activity }) => {
      activity("intro", {
        kind: "agent_message",
        text: "Looking",
        status: "done",
      });
      activity("delegate", {
        kind: "subagent",
        action: "invoke",
        title: "Check",
        agents: [],
      });
      await finish.opened;
      return "The result";
    });
    const question = thread.post("Any ideas?", { to, volunteers: true });
    await thread.waitFor(() => expect(third.started).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(first.started).toHaveLength(1);
    expect(first.started[0].access).toBe("ask");
    finish.open();
    await thread.settled();
    expect(second.started).toHaveLength(1);
    expect(first.started[1].access).toBe("edit");
    expect(third.started[1].access).toBe("ask");
    expect(first.prompts[1]).toContain("The result");
    expect(first.prompts[1]).toContain("Any ideas?");
    expect(first.prompts[1]).not.toMatch(/could not deliver|Nobody asked/);
    expect(
      thread.runs.every((r) => r.roundId === question.id && r.optional),
    ).toBe(true);
    expect(thread.transcript).toEqual([
      "You: Any ideas?",
      "gamma: The result",
      "alpha: One more thing",
    ]);
  });

  it("breaks ties by recipient order and lets a later speaker pass without restarting open discussion", async () => {
    await setup([second, third]);
    const vote = gate();
    second.script = async ({ prompt }) => {
      if (!isBid(prompt)) return "Covered, @gamma.";
      await vote.opened;
      return "Confidence: 0.7";
    };
    third.script = withBid(0.7, () => "[pass]");
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 4 });
    thread.post("What changed?", { to, volunteers: true });
    await thread.waitFor(() => expect(answers()).toHaveLength(1));
    expect(third.started).toHaveLength(1);
    vote.open();
    await thread.settled();
    expect(third.prompts[1]).toContain("Covered, @gamma.");
    expect(thread.message("Covered").to).toEqual([to[1]]);
    expect(thread.transcript).toEqual([
      "You: What changed?",
      "beta: Covered, @gamma.",
    ]);
    expect(thread.runs).toHaveLength(4);
    expect(thread.snapshot.thread.discussion?.waiting).toEqual([]);
  });

  it("rotates after one ballot until the other speakers have nothing to add", async () => {
    const fourth = new ScriptedAdapter({ id: "delta", name: "delta" });
    await setup([second, third, first, fourth]);
    const beta = ["Second", "Fourth"];
    const gamma = ["First", "Third", "Fifth"];
    first.script = withBid(0, () => "Not invited");
    second.script = withBid(0.2, () => beta.shift() ?? "[pass]");
    third.script = withBid(0.98, () => gamma.shift() ?? "[pass]");
    fourth.script = withBid(0.5, () => "[pass]");
    hub.discuss(thread.id, { action: "start", roundRobin: true, maxTurns: 20 });
    await thread.ask("Discuss", { to, volunteers: true });
    expect(thread.transcript).toEqual([
      "You: Discuss",
      "gamma: First",
      "beta: Second",
      "gamma: Third",
      "beta: Fourth",
      "gamma: Fifth",
    ]);
    expect(third.prompts[2]).toContain("Second");
    expect(second.prompts[2]).toContain("Third");
    expect(thread.runs.filter((r) => r.bid)).toHaveLength(4);
    expect(first.started).toHaveLength(1);
    expect(fourth.started).toHaveLength(2);
    expect(thread.snapshot.thread.discussion).toMatchObject({
      status: "active",
      turnsUsed: 4,
    });
  });

  it("follows join order after the last volunteer, waiting for each answer and respecting the limit", async () => {
    await setup([first, second, third], { floorMs: 20 });
    const finish = gate();
    first.script = withBid(0.7, () => "Alpha");
    third.script = withBid(1, () => "Gamma");
    second.script = withBid(0.9, async () => {
      if (second.started.length === 2) return "Beta";
      await finish.opened;
      return "More from beta";
    });
    hub.discuss(thread.id, { action: "start", roundRobin: true, maxTurns: 2 });
    thread.post("Discuss", { to, volunteers: true });
    try {
      await thread.waitFor(() => expect(second.started).toHaveLength(3));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(third.started).toHaveLength(2);
    } finally {
      finish.open();
    }
    await thread.settled();
    expect(thread.transcript).toEqual([
      "You: Discuss",
      "gamma: Gamma",
      "beta: Beta",
      "alpha: Alpha",
      "beta: More from beta",
      "gamma: Gamma",
    ]);
    expect(third.prompts[2]).toContain("More from beta");
    expect(thread.snapshot.thread.discussion?.endReason).toBe("turn_limit");
  });

  it("keeps the original speakers when explicitly resuming an interrupted rotation", async () => {
    const fourth = new ScriptedAdapter({ id: "delta", name: "delta" });
    const agents = [second, third, fourth];
    await setup(agents);
    second.script = withBid(0.5, () => "Second");
    third.script = withBid(0, () => "Not a speaker");
    fourth.script = withBid(1, () => "First");
    await thread.ask("Discuss", { to, volunteers: true });
    hub.discuss(thread.id, { action: "start", roundRobin: true, maxTurns: 1 });
    expect(thread.runs.at(-1)).toMatchObject({
      status: "queued",
      participantId: to[2],
    });
    hub.stop();
    ({ hub } = await lab.start({ local: agents }));
    thread = new ThreadUnderTest(hub, thread.id);
    expect(fourth.started).toHaveLength(2);
    fourth.script = () => "Another point";
    hub.discuss(thread.id, { action: "resumePrevious" });
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe("delta: Another point");
    expect(third.started).toHaveLength(1);
  });

  it("delivers a mention back to an earlier speaker without another ballot", async () => {
    await setup([second, third]);
    second.script = withBid(0.9, ({ request }) =>
      request.optional ? "Use a cache." : "One minute.",
    );
    third.script = withBid(0.7, () => "@beta What TTL?");
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 4 });
    await thread.ask("What should we do?", { to, volunteers: true });
    expect(thread.transcript).toEqual([
      "You: What should we do?",
      "beta: Use a cache.",
      "gamma: @beta What TTL?",
      "beta: One minute.",
    ]);
    expect(thread.runs).toHaveLength(5);
    expect(thread.runs.at(-1)).toMatchObject({
      automatic: true,
      triggerId: thread.message("What TTL?").id,
    });
    expect(second.prompts[2]).toContain("@beta What TTL?");
    expect(thread.snapshot.thread.discussion).toMatchObject({
      turnsUsed: 1,
      waiting: [],
    });
  });

  it("delivers a formatted counter-question once after enabling discussion on a Volunteers reply", async () => {
    await setup([second, third]);
    const question = "### `@gamma` への再質問\n\n改めて `@gamma` に聞きたい。";
    second.script = withBid(0.9, ({ request }) =>
      request.optional ? "First idea." : question,
    );
    third.script = withBid(0.8, ({ request }) =>
      request.optional ? "`@beta` What about cost?" : "It fits.",
    );
    await thread.ask("Discuss options.", { to, volunteers: true });
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 6 });
    await thread.settled();
    const reply = thread.message("再質問");
    expect(reply.text).toBe(question);
    expect(reply.to).toEqual([to[1]]);
    expect(thread.runs).toHaveLength(6);
    expect(thread.runs.at(-1)).toMatchObject({
      participantId: to[1],
      triggerId: reply.id,
      automatic: true,
    });
    expect(third.prompts[2]).toContain(question);
    expect(thread.transcript.at(-1)).toBe("gamma: It fits.");
  });

  it("delivers both mentions to a non-speaker once, after the round but before unrelated goal work finishes", async () => {
    const fourth = new ScriptedAdapter({ id: "delta", name: "delta" });
    await setup([first, second, third, fourth]);
    const work = gate();
    const last = gate();
    first.script = async () => {
      await work.opened;
      return "Still working.\nGoal: continue";
    };
    second.script = withBid(0.9, () => "@delta What format?");
    third.script = withBid(0.6, async () => {
      await last.opened;
      return "@delta What size?";
    });
    fourth.script = withBid(0, () => "A small CSV.");
    hub.discuss(thread.id, { action: "start", goal: "Build it", maxTurns: 2 });
    await thread.waitFor(() => expect(first.started).toHaveLength(1));
    thread.post("How should we export it?", { to, volunteers: true });
    try {
      await thread.waitFor(() => expect(third.started).toHaveLength(2));
      expect(thread.runs.filter((r) => r.automatic)).toHaveLength(1);
      last.open();
      await thread.waitFor(() =>
        expect(thread.transcript).toContain("delta: A small CSV."),
      );
      expect(fourth.prompts[1]).toContain("@delta What format?");
      expect(fourth.prompts[1]).toContain("@delta What size?");
      expect(thread.runs.at(-1)?.duringGoal).toBe(thread.runs[0].triggerId);
    } finally {
      last.open();
      work.open();
    }
    await thread.settled();
    expect(fourth.started).toHaveLength(2);
    expect(thread.snapshot.thread.discussion?.endReason).toBe("turn_limit");
  });

  it("keeps the address without asking for a reply when discussion is off", async () => {
    await setup([second, third]);
    second.script = withBid(1, () => "@gamma Check this.");
    third.script = withBid(0, () => "Not asked.");
    await thread.ask("Any ideas?", { to, volunteers: true });
    expect(thread.message("Check this").to).toEqual([to[1]]);
    expect(third.started).toHaveLength(1);
  });

  it("keeps a mention for a teammate still speaking in a different round", async () => {
    await setup([second, third]);
    const finish = gate();
    second.script = withBid(1, async ({ request }) => {
      if (!request.optional) return "Yes.";
      await finish.opened;
      return "First result.";
    });
    third.script = () => "Confidence: 0";
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 4 });
    thread.post("First topic", { to, volunteers: true });
    await thread.waitFor(() => expect(second.started).toHaveLength(2));
    third.script = withBid(1, () => "@beta Does that still apply?");
    thread.post("Second topic", { to, volunteers: true });
    await thread.waitFor(() =>
      expect(thread.snapshot.thread.discussion?.waiting).toEqual([
        { participantId: to[0], messageId: thread.message("still apply").id },
      ]),
    );
    finish.open();
    await thread.settled();
    expect(second.prompts[2]).toContain("@beta Does that still apply?");
    expect(thread.transcript.at(-1)).toBe("beta: Yes.");
  });

  it("does not call anyone back for a quote or a handle in code", async () => {
    await setup([second, third]);
    second.script = withBid(1, () => "Use a small cache.");
    third.script = withBid(
      0.5,
      () => "> Use a small cache.\n\nExample: `@beta`",
    );
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 4 });
    await thread.ask("Any ideas?", { to, volunteers: true });
    const reply = thread.message("Example:");
    expect(reply.replyTo?.messageId).toBe(thread.message("Use a small").id);
    expect(reply.to).toEqual([]);
    expect(thread.runs).toHaveLength(4);
  });

  it("gives every tied volunteer one turn, even if the first vote takes longer than Everyone allows", async () => {
    await setup([first, second, third], { bidMs: 40, volunteerBidMs: 2000 });
    const vote = gate();
    first.script = async ({ prompt }) => {
      if (!isBid(prompt)) return "First reply";
      await vote.opened;
      return "Confidence: 0.95";
    };
    second.script = withBid(0.95, () => "Second reply");
    third.script = withBid(0.8, () => "Third reply");
    thread.post("Any ideas?", { to, volunteers: true });
    await thread.waitFor(() => expect(answers()).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(second.started).toHaveLength(1);
    vote.open();
    await thread.settled();
    expect(thread.transcript).toEqual([
      "You: Any ideas?",
      "alpha: First reply",
      "beta: Second reply",
      "gamma: Third reply",
    ]);
    expect(second.prompts[1]).toContain("First reply");
    expect(third.prompts[1]).toContain("Second reply");
    expect(thread.runs).toHaveLength(6);
  });

  it("keeps a late score distinct when a provider finishes despite cancellation", async () => {
    await setup([first, second], { volunteerBidMs: 120 });
    const late = gate();
    first.script = withBid(0.95, () => "On time");
    second.script = async () => {
      await late.opened;
      return "Confidence: 0.95";
    };
    const start = second.startRun.bind(second);
    vi.spyOn(second, "startRun").mockImplementation((...args) => ({
      ...start(...args),
      cancel: async () => late.open(),
    }));
    thread.post("Any ideas?", { to, volunteers: true });
    await thread.settled();
    expect(thread.runs.filter((r) => r.bid).map((r) => r.bid)).toEqual([
      { confidence: 0.95 },
      { confidence: 0.95, ignored: true },
    ]);
    expect(thread.transcript).toEqual(["You: Any ideas?", "alpha: On time"]);
    expect(answers()).toHaveLength(1);
  });

  it("can finish without any answers, including missing and invalid bids", async () => {
    await setup([first, second, third], { volunteerBidMs: 80 });
    first.script = () => "Confidence: 0";
    second.script = () => "No score";
    third.script = async ({ signal }) => {
      await new Promise((resolve) =>
        signal.addEventListener("abort", resolve, { once: true }),
      );
      return "Confidence: 1";
    };
    thread.post("Any objections?", { to, volunteers: true });
    await thread.settled();
    expect(answers()).toEqual([]);
    expect(thread.runs).toHaveLength(3);
    expect(thread.transcript).toEqual(["You: Any objections?"]);
  });

  it("does not recruit agents who declined into an automatic goal after an edit", async () => {
    await setup();
    first.script = withBid(0.9, ({ activity }) => {
      activity("patch", {
        kind: "file_change",
        status: "done",
        description: "Edited",
      });
      return "Updated.";
    });
    second.script = withBid(0, () => "Not invited");
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 4 });
    await thread.ask("Fix it if you can", { to, volunteers: true });
    expect(thread.snapshot.thread.discussion?.goal).toBeUndefined();
    expect(thread.transcript).toEqual([
      "You: Fix it if you can",
      "alpha: Updated.",
    ]);
    expect(second.started).toHaveLength(1);
  });

  it("stops a queued volunteer even if Stop crossed their vote", async () => {
    await setup();
    const finish = gate();
    first.script = withBid(1, async () => {
      await finish.opened;
      return "@beta Your turn.";
    });
    second.script = withBid(0.6, () => "Not after Stop");
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 4 });
    thread.post("Who knows?", { to, volunteers: true });
    const vote = thread.runs.find((r) => r.bid && r.participantId === to[0])!;
    await thread.waitFor(() => expect(first.started).toHaveLength(2));
    await hub.cancelRun(thread.id, vote.id);
    finish.open();
    await thread.settled();
    expect(second.started).toHaveLength(1);
    expect(answers().find((r) => r.participantId === to[0])?.status).toBe(
      "canceled",
    );
  });

  it("keeps a retry behind the current volunteer and reuses its original bid", async () => {
    await setup();
    const finish = gate();
    first.script = withBid(1, () => {
      throw new Error("Connection lost");
    });
    second.script = withBid(0.6, async () => {
      await finish.opened;
      return "Other answer";
    });
    const question = thread.post("Who knows?", { to, volunteers: true });
    await thread.waitFor(() => expect(second.started).toHaveLength(2));
    first.script = () => "[pass]";
    const retry = hub.retryRun(
      thread.id,
      answers().find((r) => r.status === "failed")!.id,
    );
    expect(retry.roundId).toBe(question.id);
    finish.open();
    await thread.settled();
    expect(first.prompts[2]).toContain("Other answer");
    expect(thread.transcript.at(-1)).toBe("beta: Other answer");
  });

  it("keeps a direct question independent of a later volunteer's place in line", async () => {
    await setup();
    const finish = gate();
    first.script = withBid(1, async () => {
      await finish.opened;
      return "First answer";
    });
    second.script = withBid(0.6, ({ request }) =>
      request.optional ? "Second answer" : "Here",
    );
    thread.post("Who knows?", { to, volunteers: true });
    await thread.waitFor(() => expect(first.started).toHaveLength(2));
    thread.post("@beta Still there?");
    await thread.waitFor(() =>
      expect(thread.transcript).toContain("beta: Here"),
    );
    finish.open();
    await thread.settled();
    expect(second.prompts[2]).toContain("First answer");
    expect(thread.transcript.at(-1)).toBe("beta: Second answer");
  });

  it("asks even a lone free agent to opt in, without steering or queueing for a busy one", async () => {
    await setup();
    const finish = gate();
    first.script = async () => {
      await finish.opened;
      return "Done";
    };
    second.script = withBid(0.8, () => "An idea");
    thread.post("@alpha Original");
    await thread.waitFor(() => expect(first.started).toHaveLength(1));
    thread.post("Opinions?", { to, volunteers: true });
    await thread.waitFor(() =>
      expect(thread.transcript).toContain("beta: An idea"),
    );
    finish.open();
    await thread.settled();
    expect(first.started).toHaveLength(1);
    expect(second.started).toHaveLength(2);
    expect(answers()[0].missedMessageIds).toBeUndefined();
  });
});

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
