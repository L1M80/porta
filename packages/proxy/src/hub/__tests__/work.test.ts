import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gate, HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";
import type { SteerRequest } from "../../adapters/types.js";

let lab: HubLab;
let hub: ThreadHub;
let thread: ThreadUnderTest;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
let writer: string;
let reviewer: string;

const ref = (adapterId: string) => ({
  environmentId: "local",
  adapterId,
  access: "full" as const,
});

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({
    id: "codex",
    name: "Codex",
    script: () => "Done.",
  });
  claude = new ScriptedAdapter({
    id: "claude",
    name: "Claude",
    script: () => "Reviewed.",
  });
  for (const adapter of [codex, claude])
    adapter.capabilities.accessLevels.push({
      level: "full",
      name: "Full",
      description: "",
    });
  ({ hub } = await lab.start({ local: [codex, claude] }));
  const created = await hub.create({ agents: [ref("claude"), ref("codex")] });
  thread = new ThreadUnderTest(hub, created.thread.id);
  writer = thread.participant("codex");
  reviewer = thread.participant("claude");
});
afterEach(() => lab.dispose());

function assign() {
  hub.updateParticipant(thread.id, writer, { driver: true });
}

describe("one Driver and independent Reviewers", () => {
  it("keeps each participant's effort across direct and automatic turns and resets it independently", async () => {
    assign();
    hub.updateParticipant(thread.id, writer, { effort: "high" });
    hub.updateParticipant(thread.id, reviewer, { effort: "low" });
    codex.script = () => "@claude Check this.";
    hub.discuss(thread.id, { action: "start", maxTurns: 4 });
    await thread.ask("@codex Implement.");
    expect(codex.started[0].effort).toBe("high");
    expect(claude.started[0]).toMatchObject({ effort: "low", unasked: true });
    hub.updateParticipant(thread.id, reviewer, { effort: null });
    await thread.ask("@codex Again.");
    expect(codex.started[1].effort).toBe("high");
    expect(claude.started[1]).not.toHaveProperty("effort");
  });

  it("allows Full access only for the Driver on Everyone, including the first question", async () => {
    const created = await hub.create({
      agents: [ref("claude"), { ...ref("codex"), driver: true }],
      message: { clientMessageId: "first", text: "Implement this." },
    });
    const work = new ThreadUnderTest(hub, created.thread.id);
    await work.settled();
    expect(codex.started.map((r) => r.access)).toEqual(["ask", "full"]);
    expect(codex.prompts[1]).toContain("You are the Driver");
    expect(claude.started.map((r) => r.access)).toEqual(["ask", "ask"]);
    expect(claude.prompts[1]).toContain("You are a Reviewer");
    await work.ask("Is it in place?");
    expect(codex.started).toHaveLength(3);
    expect(codex.prompts[2]).toContain("Is it in place?");
    expect(codex.prompts[2]).not.toMatch(/question alone/i);
    expect(claude.started).toHaveLength(2);
    await work.ask("@claude Check it.");
    expect(claude.started[2].access).toBe("ask");
    await expect(
      hub.create({
        agents: ["claude", "codex"].map((id) => ({ ...ref(id), driver: true })),
      }),
    ).rejects.toThrow("only one Driver");
  });

  it("keeps the Reviewer's Auto for direct requests, Everyone and handoffs but not bids", async () => {
    assign();
    claude.capabilities.accessLevels.push({
      level: "auto",
      name: "Auto",
      description: "",
    });
    hub.updateParticipant(thread.id, reviewer, { access: "auto" });
    await thread.ask("@claude Check this.");
    await thread.ask("Check together.", { to: [writer, reviewer] });
    codex.script = () => "@claude Check the result.";
    hub.discuss(thread.id, { action: "start", maxTurns: 4 });
    await thread.ask("@codex Implement this.");
    expect(claude.started.map(({ access }) => access)).toEqual([
      "auto",
      "ask",
      "auto",
      "auto",
    ]);
    expect(claude.started.at(-1)?.unasked).toBe(true);
    expect(claude.prompts.at(-1)).toContain("You are a Reviewer");
  });

  it("only uses Auto when the Reviewer has it selected and still supports it", async () => {
    assign();
    const levels = claude.capabilities.accessLevels;
    levels.push({ level: "auto", name: "Auto", description: "" });
    hub.updateParticipant(thread.id, reviewer, { access: "edit" });
    await thread.ask("@claude Check this.");
    hub.updateParticipant(thread.id, reviewer, { access: "auto" });
    levels.pop();
    await thread.ask("@claude Check again.");
    expect(claude.started.map(({ access }) => access)).toEqual(["ask", "ask"]);
  });

  it("requires a separate delegation, keeps bids restricted and revokes it on downgrade", async () => {
    claude.script = () => "@codex please check.";
    hub.discuss(thread.id, { action: "start", maxTurns: 5 });
    await thread.ask("@claude start");
    expect(codex.started[0]).toMatchObject({ access: "ask", unasked: true });
    hub.updateParticipant(thread.id, writer, { fullAccessInDiscussion: true });
    await thread.ask("@claude start again");
    expect(codex.started[1]).toMatchObject({ access: "full", unasked: true });
    hub.updateParticipant(thread.id, writer, { access: "ask" });
    expect(() =>
      hub.updateParticipant(thread.id, writer, {
        fullAccessInDiscussion: true,
      }),
    ).toThrow("Full access");
    const restored = hub.updateParticipant(thread.id, writer, {
      access: "full",
    });
    expect(restored.agent?.fullAccessInDiscussion).toBeUndefined();
    hub.updateParticipant(thread.id, writer, { fullAccessInDiscussion: true });
    codex.script = () => "Confidence: 0.1";
    claude.script = () => "Confidence: 0.1";
    hub.discuss(thread.id, { action: "start", maxTurns: 2, open: true });
    await thread.settled();
    await thread.ask("Who knows?", { to: [] });
    expect(
      thread.runs.filter((r) => r.bid && r.participantId === writer).at(-1)
        ?.access,
    ).toBe("ask");
  });

  it("switches roles atomically and never lets a Reviewer opt into automatic Full access", async () => {
    assign();
    hub.updateParticipant(thread.id, writer, { fullAccessInDiscussion: true });
    hub.updateParticipant(thread.id, reviewer, { driver: true });
    const agents = thread.snapshot.thread.participants.filter((p) => p.agent);
    expect(agents.filter((p) => p.agent?.driver).map((p) => p.id)).toEqual([
      reviewer,
    ]);
    expect(
      agents.find((p) => p.id === writer)?.agent?.fullAccessInDiscussion,
    ).toBeUndefined();
    expect(() =>
      hub.updateParticipant(thread.id, writer, {
        fullAccessInDiscussion: true,
      }),
    ).toThrow();
    hub.updateParticipant(thread.id, reviewer, { driver: false });
    await thread.ask("Both", { to: [writer, reviewer] });
    expect(thread.runs.filter((r) => !r.bid).map((r) => r.access)).toEqual([
      "full",
      "full",
    ]);
  });

  it("answers Whoever without waking an idle Reviewer for a bid or a pass", async () => {
    assign();
    claude.script = () => "[pass]";
    codex.script = () => "Implemented.";
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 3 });
    await thread.ask("Do it", { to: [] });
    expect(thread.runs.map((r) => r.role)).toEqual(["driver"]);
    expect(claude.started).toHaveLength(0);
    expect(thread.runs.filter((r) => r.bid)).toHaveLength(0);
    expect(thread.transcript).toEqual(["You: Do it", "Codex: Implemented."]);
  });

  it.each([{}, { open: true }, { roundRobin: true }])(
    "returns fixes to the Driver and checks independently: %j",
    async (policy) => {
      assign();
      hub.updateParticipant(thread.id, writer, {
        fullAccessInDiscussion: true,
      });
      codex.script = () =>
        codex.started.length === 1
          ? "Added.\nGoal: ready"
          : "Fixed.\nGoal: ready";
      claude.script = () =>
        claude.started.length === 1
          ? "Missing checks.\nGoal: continue"
          : "All pass.\nGoal: verified";
      hub.discuss(thread.id, {
        action: "start",
        goal: "Implement and test",
        maxTurns: 6,
        ...policy,
      });
      await thread.settled();
      expect(thread.runs.map((r) => [r.role, r.goalStep, r.access])).toEqual([
        ["driver", "progress", "full"],
        ["reviewer", "verify", "ask"],
        ["driver", "progress", "full"],
        ["reviewer", "verify", "ask"],
      ]);
      expect(thread.snapshot.thread.discussion?.endReason).toBe(
        "goal_verified",
      );
    },
  );
});

async function startWork(steer?: (request: SteerRequest) => Promise<boolean>) {
  const active = gate();
  codex.steer = steer;
  codex.script = async ({ activity }) => {
    if (codex.started.length > 1) return "Updated.";
    activity("intro", {
      kind: "agent_message",
      text: "I will check first.",
      status: "done",
    });
    await active.opened;
    return "Original answer. @claude please review.";
  };
  thread.post("@codex implement");
  await thread.waitFor(() =>
    expect(thread.runs[0].acknowledgement).toBe("I will check first."),
  );
  const runIds = [thread.runs[0].id];
  return {
    release: active.open,
    send: (text: string, clientMessageId: string = text) =>
      thread.post(text, {
        clientMessageId,
        to: [writer],
        followUp: { mode: "steer", runIds },
      }),
  };
}

describe("delivery during work", () => {
  it("queues every correction and suppresses a stale handoff when steering is unavailable", async () => {
    hub.discuss(thread.id, { action: "start", maxTurns: 4 });
    const { release, send } = await startWork();
    const one = send("Add the cache.");
    const two = send("Which tests?");
    expect(thread.runs[1].messageIds).toEqual([one.id, two.id]);
    expect(thread.transcript).toHaveLength(3);
    release();
    await thread.settled();
    expect(codex.prompts[1]).toContain(
      "Address every request in messages 2 and 3",
    );
    expect(thread.runs[0].missedMessageIds).toEqual([one.id, two.id]);
    expect(thread.runs[1].missedMessageIds).toBeUndefined();
    expect(claude.started).toHaveLength(0);
  });

  it("queues under new permissions instead of steering a more privileged turn", async () => {
    const steer = vi.fn(async () => true);
    const { send, release } = await startWork(steer);
    expect(() =>
      hub.updateParticipant(thread.id, reviewer, { driver: true }),
    ).toThrow("before changing the Driver");
    hub.updateParticipant(thread.id, writer, { access: "ask" });
    send("Verify without editing");
    release();
    await thread.settled();
    expect(steer).not.toHaveBeenCalled();
    expect(codex.started.map((r) => r.access)).toEqual(["full", "ask"]);
  });

  it("waits for receipts, preserves order and never resends accepted corrections", async () => {
    const first = gate();
    const observed = vi.fn(async (_input: SteerRequest) => {
      await first.opened;
      return true;
    });
    const { send, release } = await startWork(observed);
    const a = send("Add tests.");
    expect(send("Add tests.").id).toBe(a.id);
    const b = send("No GUI.");
    await thread.waitFor(() => expect(observed).toHaveBeenCalledTimes(1));
    expect(thread.runs).toHaveLength(1);
    first.open();
    await thread.waitFor(() =>
      expect(thread.runs[0].messageIds).toContain(b.id),
    );
    expect(observed.mock.calls.map(([r]) => r.nativeTurnId)).toEqual(
      Array(2).fill(thread.runs[0].nativeTurnId),
    );
    expect(observed.mock.calls[0][0].context).toContain("Add tests.");
    expect(observed.mock.calls[1][0].context).toContain("No GUI.");
    release();
    await thread.settled();
    expect(thread.runs[0].steers?.map((s) => s.status)).toEqual([
      "accepted",
      "accepted",
    ]);
    expect(thread.runs[0].missedMessageIds).toBeUndefined();
    expect(thread.runs).toHaveLength(1);
    await thread.ask("@codex next");
    expect(codex.prompts[1]).not.toContain("Add tests.");
  });

  it.each([true, false])(
    "settles a receipt racing with completion: %s",
    async (accepted) => {
      const receipt = gate();
      const { send, release } = await startWork(async () => {
        await receipt.opened;
        return accepted;
      });
      const correction = send("Also test.");
      release();
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(thread.runs[0].status).toBe("running");
      receipt.open();
      await thread.settled();
      expect(thread.runs).toHaveLength(accepted ? 1 : 2);
      expect(thread.runs.at(-1)?.messageIds).toContain(correction.id);
      expect(thread.runs[0].missedMessageIds).toEqual(
        accepted ? undefined : [correction.id],
      );
    },
  );

  it("does not turn a lost receipt into a second execution", async () => {
    const { send, release } = await startWork(async () => {
      throw Error("lost");
    });
    const update = send("Only once.");
    release();
    await thread.settled();
    expect(thread.runs).toHaveLength(1);
    expect(thread.runs[0].steers?.[0].status).toBe("unknown");
    expect(thread.runs[0].missedMessageIds).toEqual([update.id]);
    await thread.ask("@codex next");
    expect(codex.prompts[1]).not.toContain("Only once.");
  });

  it("never replays a reserved update when recovering a live run after restart", async () => {
    const receipt = gate();
    const { send, release } = await startWork(async () => {
      await receipt.opened;
      return true;
    });
    send("Reserved update");
    expect(thread.runs[0].steers?.[0].status).toBe("sending");
    hub.stop();
    const restarted = await lab.start({ local: [codex, claude] });
    const reopened = new ThreadUnderTest(restarted.hub, thread.id);
    expect(reopened.runs[0].canSteer).toBeUndefined();
    expect(reopened.runs[0].steers?.[0].status).toBe("unknown");
    receipt.open();
    release();
    await reopened.settled();
    await reopened.ask("@codex next");
    expect(codex.started).toHaveLength(2);
    expect(codex.prompts[1]).not.toContain("Reserved update");
  });

  it("splits an oversized batch rather than dropping the oldest question", async () => {
    const { send, release } = await startWork();
    const a = send("a".repeat(100000), "a");
    const b = send("b".repeat(100000), "b");
    const c = send("Also add tests", "c");
    expect(thread.runs.slice(1).map((r) => r.messageIds)).toEqual([
      [a.id, b.id],
      [c.id],
    ]);
    release();
    await thread.settled();
    expect(codex.prompts[1]).toContain(a.text);
    expect(codex.prompts[1]).toContain(b.text);
    expect(codex.prompts[2]).toContain(c.text);
  });

  it.each([
    { pending: [100_000], queued: [100_000, 100_000] },
    { pending: [100_000], queued: [100_000, 100_000, 20] },
    { pending: [20, 100_000], queued: [90_000, 90_000] },
  ])(
    "delivers refused updates in order across split batches: %j",
    async ({ pending, queued }) => {
      const receipt = gate();
      const steer = vi.fn(async () => {
        await receipt.opened;
        return false;
      });
      const { send, release } = await startWork(steer);
      const sizes = [...pending, ...queued];
      const requests = sizes.map((size, i) =>
        `Request ${i}:`.padEnd(size, "x"),
      );
      for (const [i, text] of requests.entries()) {
        if (i < pending.length) send(text, String(i));
        else thread.post(text, { to: [writer] });
      }
      await thread.waitFor(() => expect(steer).toHaveBeenCalledTimes(1));
      receipt.open();
      release();
      await thread.settled();

      const delivered = codex.prompts.flatMap(
        (prompt) => prompt.match(/Request \d+:/g) ?? [],
      );
      expect(delivered).toEqual(requests.map((_, i) => `Request ${i}:`));
      expect(steer).toHaveBeenCalledTimes(1);
    },
  );

  it("does not drop a preceding correction when an interrupt overtakes it", async () => {
    const { send, release } = await startWork(async () => true);
    const a = send("Use the cache.");
    const b = thread.post("Do not use GUI.", {
      to: [writer],
      followUp: { mode: "interrupt", runIds: [thread.runs[0].id] },
    });
    await thread.waitFor(() =>
      expect(thread.runs[1].messageIds).toEqual([a.id, b.id]),
    );
    expect(thread.runs[1].continueAfter).toBe(thread.runs[0].id);
    release();
    await thread.settled();
    expect(codex.prompts[1]).toContain("Use the cache.");
  });

  it("does not interrupt a different run on a delayed post", async () => {
    const { release } = await startWork();
    thread.post("Wait", {
      to: [writer],
      followUp: { mode: "interrupt", runIds: ["old"] },
    });
    expect(thread.runs[0].stopRequestedAt).toBeUndefined();
    release();
    await thread.settled();
    expect(thread.runs[1].status).toBe("completed");
  });

  it("continues only when the requested stop was confirmed", async () => {
    codex.script = ({ signal }) =>
      codex.started.length > 1
        ? "Corrected."
        : new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(Error("stop"))),
          );
    thread.post("@codex start");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeTruthy(),
    );
    const first = thread.runs[0].id;
    thread.post("No GUI.", {
      to: [writer],
      followUp: { mode: "interrupt", runIds: [first] },
    });
    await thread.settled();
    expect(thread.runs.map((r) => r.status)).toEqual(["canceled", "completed"]);
    expect(codex.prompts[1]).toContain("Inspect the work already done");
    expect(codex.prompts[1]).toContain("No GUI.");
  });

  it("does not start new work after an unconfirmed stop", async () => {
    const { release } = await startWork();
    thread.post("Do it differently.", {
      to: [writer],
      followUp: { mode: "interrupt", runIds: [thread.runs[0].id] },
    });
    await thread.settled();
    expect(codex.started).toHaveLength(1);
    expect(thread.runs[1].status).toBe("failed");
    release();
  });
});
