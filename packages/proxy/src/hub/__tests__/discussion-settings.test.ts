/** The human changes the settings of a discussion while it goes on. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Discussion, DiscussionSettings } from "../../contract/index.js";
import { gate, HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { isBid, ScriptedAdapter } from "../../testing/scripted-adapter.js";
import { discussionAfterRestart } from "../discussion.js";
import { ThreadState } from "../thread-state.js";
import type { ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
let thread: ThreadUnderTest;
/** Who had a turn to speak, in order. */
let turns: string[];

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  ({ hub } = await lab.start({ local: [codex, claude] }));
  turns = [];
  says(codex);
  says(claude);
  const { thread: created } = await hub.create({
    agents: ["codex", "claude"].map((adapterId) => ({
      environmentId: "local",
      adapterId,
    })),
  });
  thread = new ThreadUnderTest(hub, created.id);
});

afterEach(() => lab.dispose());

/** What an agent says in its turns. After that, it has nothing to say. */
function says(agent: ScriptedAdapter, ...answers: string[]): void {
  agent.script = ({ prompt, usage }) => {
    if (isBid(prompt)) return answers.length > 0 ? "0.2" : "0.0";
    turns.push(agent.id);
    usage({ inputTokens: 900, outputTokens: 100, totalTokens: 1_000 });
    return answers.shift() ?? "[pass]";
  };
}

/** Both agents keep asking each other, forever if nobody stops them. */
function argueForever(): void {
  says(codex, ...Array<string>(60).fill("@claude your turn."));
  says(claude, ...Array<string>(60).fill("@codex your turn."));
}

/** Holds an agent back in its next turn, until the returned function is called. */
function hold(agent: ScriptedAdapter): () => void {
  const { script } = agent;
  const { opened, open: release } = gate();
  agent.script = async (tools) => {
    if (isBid(tools.prompt)) return script(tools);
    agent.script = script;
    await opened;
    return script(tools);
  };
  return release;
}

const start = (settings: DiscussionSettings) =>
  hub.discuss(thread.id, { action: "start", ...settings });
const change = (settings: DiscussionSettings) =>
  hub.discuss(thread.id, { action: "change", ...settings });
const discussion = (): Discussion => thread.snapshot.thread.discussion!;

/** Until nobody has anything to add. */
const rest = async () => {
  await new Promise((resolve) => setTimeout(resolve, 40));
  await thread.settled();
};
const working = (agent: ScriptedAdapter) =>
  thread.waitFor(() => expect(agent.started).toHaveLength(1));

describe("discussion mode across restarts", () => {
  const restart = async () => {
    hub.stop();
    ({ hub } = await lab.start({ local: [codex, claude] }));
    thread = new ThreadUnderTest(hub, thread.id);
  };

  it("recovers old restart pauses with an outstanding offer, but never manual pauses", async () => {
    start({ open: true, maxTurns: 6 });
    hub.discuss(thread.id, { action: "pause" });
    await thread.ask("Old question", { to: [] });
    const state = new ThreadState();
    const snapshot = thread.snapshot;
    for (const p of snapshot.thread.participants)
      state.participants.set(p.id, p);
    const message = snapshot.messages[0];
    state.apply({
      type: "message.saved",
      message,
      seq: message.seq,
      at: message.createdAt,
    });
    state.discussion = discussion();
    expect(discussionAfterRestart(state)).toBeUndefined();
    state.discussion = { ...discussion(), note: "Porta was restarted." };
    expect(discussionAfterRestart(state)).toMatchObject({
      status: "active",
      restart: { offerId: message.id },
    });
  });

  it.each([{}, { roundRobin: true }, { open: true }])(
    "keeps the idle policy %j on without offering the last message after a settings edit",
    async (policy) => {
      start({ maxTurns: 6, ...policy });
      await thread.ask("@codex Earlier.");
      await restart();
      expect(discussion()).toMatchObject({
        status: "active",
        maxTurns: 6,
        ...policy,
      });
      const count = thread.runs.length;
      change({ open: true, minConfidence: 0.1, maxTurns: 10 });
      await rest();
      expect(thread.runs).toHaveLength(count);
      says(claude, "Fresh answer.");
      await thread.ask("New question?", { to: [] });
      expect(thread.message("New question?").toAnybody).toBe(true);
      expect(thread.transcript.at(-1)).toBe("Claude Code: Fresh answer.");
    },
  );

  it("keeps a goal across settings edits and a fresh conversation until explicit resume", async () => {
    const goal = "Prior goal";
    start({ goal, roundRobin: true, maxTurns: 12 });
    const checkpoint = discussion().goalState;
    await restart();
    change({ open: true, goal, maxTurns: 10, minConfidence: 0.1 });
    await rest();
    expect(discussion()).toMatchObject({
      status: "active",
      open: true,
      restart: { goal: true },
      goalState: checkpoint,
    });
    expect(turns).toEqual([]);
    says(codex, "A new answer.");
    await thread.ask("A different subject?", { to: [] });
    expect(turns).toEqual(["codex"]);
    expect(codex.prompts.at(-1)).not.toContain(goal);
    expect(codex.prompts.at(-1)).not.toContain("Work toward the user's goal");
    expect(discussion().goalState).toEqual(checkpoint);
    await restart();
    change({ goal, roundRobin: true, maxTurns: 10 });
    expect(turns).toEqual(["codex"]);
    says(codex, "Done.\nGoal: ready");
    says(claude, "Verified.\nGoal: verified");
    hub.discuss(thread.id, { action: "resumePrevious" });
    await thread.settled();
    expect(turns).toEqual(["codex", "codex", "claude"]);
    expect(discussion().endReason).toBe("goal_verified");
  });

  it("keeps earlier handoffs separate even when the same agent answers a fresh question", async () => {
    start({ maxTurns: 8 });
    hub.discuss(thread.id, { action: "pause" });
    says(codex, "@claude Review the previous patch.");
    await thread.ask("@codex Earlier request");
    hub.discuss(thread.id, { action: "resume" });
    await restart();
    const held = discussion().restart!.waiting;
    expect(held).toHaveLength(1);
    says(claude, "A separate answer.", "Earlier review.");
    await thread.ask("@claude New topic");
    expect(claude.prompts[0]).not.toContain("Review the previous patch.");
    expect(discussion().restart!.waiting).toEqual(held);
    hub.discuss(thread.id, { action: "pause" });
    hub.discuss(thread.id, { action: "resume" });
    await rest();
    expect(claude.started).toHaveLength(1);
    hub.discuss(thread.id, { action: "resumePrevious" });
    await thread.settled();
    expect(claude.prompts[1]).toContain("Review the previous patch.");
    expect(claude.started).toHaveLength(2);
  });

  it("does not bid on edits to a held goal after a new exchange", async () => {
    const settings = { open: true, maxTurns: 10, tokenBudget: 3000 };
    start({ ...settings, goal: "Earlier objective" });
    await restart();
    await thread.ask("Any news?", { to: [] });
    const count = thread.runs.length;
    change({ ...settings, goal: "Revised objective" });
    await rest();
    expect(thread.runs).toHaveLength(count);
    expect(discussion().restart?.goal).toBe(true);
  });

  it("switches an existing pause to new messages without automatically continuing a blocked goal", async () => {
    says(codex, "Which branch?\nGoal: blocked");
    start({ goal: "Previous goal", maxTurns: 8 });
    await thread.settled();
    expect(discussion().status).toBe("paused");
    hub.discuss(thread.id, { action: "newMessages" });
    await rest();
    expect(discussion()).toMatchObject({
      status: "active",
      restart: { goal: true },
    });
    expect(turns).toEqual(["codex"]);
    says(claude, "New answer.");
    await thread.ask("@claude Another question");
    expect(turns).toEqual(["codex", "claude"]);
    expect(claude.prompts.at(-1)).not.toContain("Previous goal");
    expect(thread.transcript.at(-1)).toBe("Claude Code: New answer.");
  });

  it("moves an unsent reservation to the earlier queue when switching on only new messages", async () => {
    start({ maxTurns: 5 });
    hub.discuss(thread.id, { action: "pause" });
    says(codex, "@claude Please check.");
    await thread.ask("@codex Prepare it.");
    hub.discuss(thread.id, { action: "resume" });
    hub.discuss(thread.id, { action: "pause" });
    hub.discuss(thread.id, { action: "newMessages" });
    await rest();
    expect(claude.started).toHaveLength(0);
    expect(discussion().turnsUsed).toBe(0);
    expect(discussion().restart?.waiting).toHaveLength(1);
    hub.discuss(thread.id, { action: "resumePrevious" });
    await rest();
    expect(claude.started).toHaveLength(1);
  });
});

describe("goals", () => {
  const goal = "Add the cache and test it";

  it("hands work back for fixes, then requires a different agent to verify it", async () => {
    says(
      codex,
      "Added the cache.\nGoal: ready",
      "Added two tests.\nGoal: ready",
    );
    says(
      claude,
      "No tests found.\nGoal: continue",
      "Both tests passed.\nGoal: verified",
    );
    start({ goal });
    await thread.settled();
    expect(turns).toEqual(["codex", "claude", "codex", "claude"]);
    expect(thread.snapshot.messages[0].text).toBe(goal);
    expect(codex.started[0]).toMatchObject({ access: "ask", unasked: true });
    expect(claude.started[0].prompt).toContain("Independently check");
    expect(codex.started[1].context).toContain("No tests found.");
    expect(claude.started[1].context).toContain(goal);
    expect(discussion()).toMatchObject({
      goal,
      status: "ended",
      endReason: "goal_verified",
      turnsUsed: 4,
      tokensUsed: 4000,
    });
  });

  it("neither accepts self-certification nor treats silence as completion", async () => {
    says(codex, "Trust me.\nGoal: verified");
    start({ goal });
    await thread.settled();
    expect(turns).toEqual(["codex", "claude"]);
    expect(discussion()).toMatchObject({
      status: "paused",
      note: expect.stringMatching(/no clear handoff/),
    });
  });

  it("stops a loop of identical progress reports", async () => {
    const progress = "Starting.\nGoal: continue";
    says(codex, progress, progress);
    says(claude, progress);
    start({ goal });
    await thread.settled();
    expect(discussion()).toMatchObject({
      status: "paused",
      note: expect.stringMatching(/repeated/),
    });
  });

  it("waits for the user while blocked, preserves its checkpoint on restart and resumes", async () => {
    says(codex, "Which branch?\nGoal: blocked");
    start({ goal });
    await thread.settled();
    expect(discussion()).toMatchObject({
      status: "paused",
      note: expect.stringMatching(/needs your help/),
    });
    hub.stop();
    ({ hub } = await lab.start({ local: [codex, claude] }));
    thread = new ThreadUnderTest(hub, thread.id);
    expect(discussion().status).toBe("paused");
    await thread.ask("Use develop.", { to: [] });
    expect(codex.started).toHaveLength(1);
    says(codex, "Develop is ready.\nGoal: ready");
    says(claude, "Independently tested.\nGoal: verified");
    hub.discuss(thread.id, { action: "resume" });
    await thread.settled();
    expect(codex.started[1].context).toContain("Use develop.");
    expect(discussion().endReason).toBe("goal_verified");
  });

  it("does not let an old verification cover newer instructions", async () => {
    says(codex, "Ready.\nGoal: ready", "Need details.\nGoal: blocked");
    says(claude, "Checked old work.\nGoal: verified");
    const release = hold(claude);
    start({ goal });
    await working(claude);
    thread.post("Additional requirement.", { to: [] });
    release();
    await thread.settled();
    expect(turns).toEqual(["codex", "claude", "codex"]);
    expect(discussion().status).toBe("paused");
  });

  it("honors a token budget and rejects empty goals and conflicting styles", async () => {
    expect(() => start({ goal: " " })).toThrow(/Enter a goal/);
    expect(() => start({ goal, open: true, roundRobin: true })).toThrow(
      /one way/,
    );
    expect(() => start({ goal, maxTurns: 0 })).toThrow(/between/);
    expect(() => start({ goal, durationMinutes: 480, maxTurns: 51 })).toThrow(
      /between/,
    );
    says(codex, "Done.\nGoal: ready");
    start({ goal, tokenBudget: 1_000 });
    await thread.settled();
    expect(turns).toEqual(["codex"]);
    expect(discussion().endReason).toBe("token_budget");
  });

  it("adds a goal to a running open discussion without resetting its deadline or quota", async () => {
    start({ open: true, durationMinutes: 480, minConfidence: 1 });
    const { id, endsAt } = discussion();
    says(codex, "@claude Check this.");
    says(claude, "Not yet.");
    await thread.ask("@codex begin.");
    const used = discussion().tokensUsed;
    const before = discussion().turnsUsed;
    expect(used).toBeGreaterThan(0);
    says(codex, "Implemented.\nGoal: ready");
    says(claude, "Checked the suite.\nGoal: verified");
    change({ open: true, goal, durationMinutes: 480, minConfidence: 1 });
    await thread.settled();
    expect(discussion()).toMatchObject({
      id,
      endsAt,
      open: true,
      goal,
      endReason: "goal_verified",
      turnsUsed: before + 2,
    });
    expect(discussion().tokensUsed).toBeGreaterThanOrEqual(used + 2000);
    expect(
      thread.snapshot.messages.filter((m) => m.text === goal),
    ).toHaveLength(1);
  });

  it("edits the speaking policy independently, drops the goal and does not resume a pause", async () => {
    start({ open: true, maxTurns: 10 });
    hub.discuss(thread.id, { action: "pause" });
    change({ open: true, goal, maxTurns: 10, durationMinutes: 480 });
    const { id, endsAt, goalState } = discussion();
    change({ roundRobin: true, goal, maxTurns: 10, durationMinutes: 480 });
    expect(discussion()).toMatchObject({
      goalState,
      roundRobin: true,
      id,
      endsAt,
      status: "paused",
    });
    expect(discussion().open).toBeUndefined();
    expect(
      thread.snapshot.messages.filter((m) => m.text === goal),
    ).toHaveLength(1);
    change({ maxTurns: 10 });
    expect(discussion().goal).toBeUndefined();
    expect(discussion().goalState).toBeUndefined();
    expect(discussion().roundRobin).toBeUndefined();
    expect(discussion().status).toBe("paused");
    expect(thread.runs).toHaveLength(0);
  });

  it("keeps a pending direct question ahead of a newly attached goal checkpoint", async () => {
    start({ maxTurns: 10 });
    hub.discuss(thread.id, { action: "pause" });
    says(
      codex,
      "@claude can you test it?",
      "Independently checked.\nGoal: verified",
    );
    await thread.ask("@codex begin.");
    const before = discussion().waiting;
    expect(before).toHaveLength(1);
    change({ goal, maxTurns: 10 });
    expect(discussion().waiting).toEqual(before);
    says(claude, "Added and ran the tests.\nGoal: ready");
    hub.discuss(thread.id, { action: "resume" });
    await thread.settled();
    expect(turns).toEqual(["codex", "claude", "codex"]);
    expect(discussion().endReason).toBe("goal_verified");
  });

  it("never applies a verdict to a replacement goal", async () => {
    says(codex, "Old result.\nGoal: ready", "Which format?\nGoal: blocked");
    says(claude, "Old work checked.\nGoal: verified");
    const release = hold(claude);
    start({ goal });
    await working(claude);
    change({ goal: "Produce a separate report" });
    release();
    await thread.settled();
    expect(discussion()).toMatchObject({
      status: "paused",
      goal: "Produce a separate report",
    });
    expect(discussion().endReason).toBeUndefined();
    expect(codex.started[1].context).toContain("Produce a separate report");
  });

  it("does not override a turn cap to force a goal verification", async () => {
    says(codex, "Candidate.\nGoal: ready");
    start({
      goal,
      open: true,
      maxTurns: 1,
      durationMinutes: 480,
      minConfidence: 1,
    });
    await thread.settled();
    expect(turns).toEqual(["codex"]);
    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "turn_limit",
      turnsUsed: 1,
    });
  });

  it("counts bids against a goal budget and never starts a progress check past it", async () => {
    says(codex, "Candidate.\nGoal: ready");
    start({ goal, open: true, minConfidence: 0, tokenBudget: 1 });
    await thread.settled();
    expect(turns).toEqual([]);
    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "token_budget",
      turnsUsed: 0,
    });
  });
});

describe("wall-clock limits", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("can go past 50 turns, but never hands off at the eight-hour deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const end = Date.now() + 8 * 60 * 60 * 1000;
    let count = 0;
    codex.script = claude.script = () => {
      if (++count === 51) vi.setSystemTime(end);
      if (count > 52) throw Error("overrun");
      return "Step " + count + ".\nGoal: continue";
    };
    start({ goal: "Finish all steps", durationMinutes: 480 });
    await thread.settled();
    expect(count).toBe(51);
    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "time_limit",
      turnsUsed: 51,
      endsAt: new Date(end).toISOString(),
    });
  });

  it("ends a paused discussion on time, including after changing settings", () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    start({ open: true, durationMinutes: 480 });
    const end = discussion().endsAt;
    vi.advanceTimersByTime(60_000);
    change({ open: true, durationMinutes: 480, tokenBudget: 1234 });
    expect(discussion().endsAt).toBe(end);
    hub.discuss(thread.id, { action: "pause" });
    vi.advanceTimersByTime(479 * 60_000);
    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "time_limit",
    });
    expect(() => hub.discuss(thread.id, { action: "resume" })).toThrow(
      /No discussion/,
    );
  });

  it("keeps a timed open discussion's cumulative budget across posts", async () => {
    says(codex, "@claude one", "@claude two");
    says(claude, "First", "Second");
    start({ open: true, durationMinutes: 480, tokenBudget: 2_000 });
    await thread.ask("@codex begin.");
    const first = discussion().tokensUsed;
    // Includes the estimate for the other agent's bid.
    expect(first).toBeGreaterThanOrEqual(1000);
    await thread.ask("@codex again.");
    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "token_budget",
      tokensUsed: first + 1000,
    });
  });

  it("removes the old timer and limit when switching modes", () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    start({ maxTurns: 2 });
    change({ durationMinutes: 1 });
    expect(discussion().maxTurns).toBeUndefined();
    change({ maxTurns: 3 });
    vi.advanceTimersByTime(61_000);
    expect(discussion().endsAt).toBeUndefined();
    expect(discussion().durationMinutes).toBeUndefined();
    expect(discussion().status).toBe("active");
  });
});

describe("agents that answer when somebody speaks to them", () => {
  it("go on for longer, and what they have used still counts", async () => {
    argueForever();
    const release = hold(claude);
    start({ maxTurns: 2 });
    const { id, startedAt } = discussion();
    thread.post("@codex begin.");
    await working(claude);
    change({ maxTurns: 4 });
    release();
    await rest();
    expect(turns).toEqual(["codex", "claude", "codex", "claude", "codex"]);
    expect(discussion()).toMatchObject({
      id,
      startedAt,
      status: "ended",
      endReason: "turn_limit",
      maxTurns: 4,
      turnsUsed: 4,
      tokensUsed: 4_000,
    });
  });

  it("finish the turn at work when the new limit is reached already", async () => {
    argueForever();
    start({ maxTurns: 10 });
    const release = hold(claude);
    thread.post("@codex begin.");
    await working(claude);
    change({ maxTurns: 1 });
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 1 });
    release();
    await rest();
    expect(turns).toEqual(["codex", "claude"]);
    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "turn_limit",
      turnsUsed: 1,
    });
  });

  it.each([
    ["turns", { maxTurns: 1 }, "turn_limit"],
    ["tokens", { maxTurns: 9, tokenBudget: 1_000 }, "token_budget"],
  ])(
    "end at once when nobody works and the new limit of %s is reached",
    async (_what, settings, endReason) => {
      says(codex, "@claude your turn.");
      says(claude, "I agree.");
      start({ maxTurns: 5 });
      await thread.ask("@codex begin.");
      await rest();
      expect(discussion()).toMatchObject({ status: "active", turnsUsed: 1 });
      change(settings);
      expect(discussion()).toMatchObject({ status: "ended", endReason });
      expect(discussion().endedAt).toBeDefined();
    },
  );

  it("do not count what the human asks for as a turn at work", async () => {
    says(codex, "@claude your turn.");
    says(claude, "I agree.");
    start({ maxTurns: 5 });
    await thread.ask("@codex begin.");
    await rest();
    says(codex, "Done.");
    const release = hold(codex);
    thread.post("@codex summarize it.");
    await thread.waitFor(() => expect(codex.started).toHaveLength(2));
    change({ maxTurns: 1 });
    expect(discussion()).toMatchObject({ status: "ended", turnsUsed: 1 });
    release();
    await rest();
    expect(thread.transcript.at(-1)).toBe("Codex: Done.");
  });

  it("stay paused, and go on with the new limit when the human resumes", async () => {
    argueForever();
    const { script } = claude;
    claude.script = () => {
      throw new Error("Out of credit");
    };
    start({ maxTurns: 9 });
    await thread.ask("@codex begin.");
    await rest();
    const paused = {
      status: "paused",
      note: "Claude Code did not finish its turn.",
      turnsUsed: 1,
    };
    expect(discussion()).toMatchObject(paused);

    change({ maxTurns: 3 });
    await rest();
    expect(discussion()).toMatchObject({ ...paused, maxTurns: 3 });
    expect(turns).toEqual(["codex"]);

    claude.script = script;
    await thread.ask("@claude go on.");
    hub.discuss(thread.id, { action: "resume" });
    await rest();
    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "turn_limit",
      turnsUsed: 3,
    });
  });

  it("have no limit of tokens any more when the human takes it away", async () => {
    argueForever();
    const release = hold(claude);
    start({ maxTurns: 3, tokenBudget: 1_000 });
    thread.post("@codex begin.");
    await working(claude);
    change({ maxTurns: 3 });
    release();
    await rest();
    expect(discussion()).toMatchObject({
      endReason: "turn_limit",
      tokensUsed: 3_000,
    });
    expect(discussion()).not.toHaveProperty("tokenBudget");
  });
});

describe("agents that join in by themselves", () => {
  it("checks the minimum even for the only possible listener", async () => {
    says(codex, "First.");
    says(claude, "Second.");
    start({ open: true, maxTurns: 4, minConfidence: 1 });
    await thread.ask("@codex start.");
    await rest();
    expect(turns).toEqual(["codex"]);
    expect(thread.runs.at(-1)?.bid).toEqual({ confidence: 0.2 });
    expect(discussion().turnsUsed).toBe(0);
    change({ open: true, maxTurns: 4, minConfidence: 0.2 });
    await rest();
    expect(turns).toEqual(["codex", "claude"]);
    expect(discussion().turnsUsed).toBe(1);
  });

  it("speak at once when the least number is lower, without a new number", async () => {
    says(codex, "A cache is missing.");
    start({ open: true, maxTurns: 9, minConfidence: 0.5 });
    await thread.ask("The list is slow.", { to: [] });
    await rest();
    expect(turns).toEqual([]);
    const asked = codex.started.length;

    change({ open: true, maxTurns: 9, minConfidence: 0.1 });
    expect(discussion()).toMatchObject({ minConfidence: 0.1 });
    await rest();
    expect(thread.transcript.at(-1)).toBe("Codex: A cache is missing.");
    expect(turns).toEqual(["codex"]);
    expect(claude.started).toHaveLength(2);
    expect(codex.started).toHaveLength(asked + 1);
  });

  it("go on when they get more turns", async () => {
    says(codex, "One.", "Three.");
    says(claude, "Two.", "Four.");
    start({ open: true, minConfidence: 0.2, maxTurns: 1 });
    await thread.ask("@codex begin.");
    await rest();
    expect(thread.transcript.at(-1)).toBe("Claude Code: Two.");
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 1 });

    change({ open: true, minConfidence: 0.2, maxTurns: 2 });
    await rest();
    expect(thread.transcript.at(-1)).toBe("Codex: Three.");
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 2 });
  });

  it("wait for the human when the new limit is reached already", async () => {
    says(codex, "One.");
    says(claude, "Two.");
    start({ open: true, minConfidence: 0.2, maxTurns: 9 });
    await thread.ask("@codex begin.");
    await rest();
    change({ open: true, minConfidence: 0.2, maxTurns: 1 });
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 1 });
  });

  it("only begin with it when the human switches that on", async () => {
    says(codex, "Use a map.");
    start({ maxTurns: 9 });
    await thread.ask("@codex how do we cache this?");
    await rest();
    expect(turns).toEqual(["codex"]);

    says(claude, "It will grow forever.");
    change({ open: true, minConfidence: 0.2, maxTurns: 9 });
    await rest();
    expect(thread.transcript.at(-1)).toBe("Claude Code: It will grow forever.");
  });

  it("only answer each other when the human switches it off", async () => {
    start({ open: true, maxTurns: 9, minConfidence: 0.1 });
    change({ maxTurns: 9 });
    expect(discussion()).not.toHaveProperty("open");
    expect(discussion()).not.toHaveProperty("minConfidence");
    says(codex, "Use a map.", "@claude is that right?");
    says(claude, "Yes.");
    await thread.ask("@codex how do we cache this?");
    await rest();
    expect(turns).toEqual(["codex"]);
    await thread.ask("@codex are you sure?");
    await rest();
    expect(turns).toEqual(["codex", "codex", "claude"]);
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 1 });
  });
});

it("counts no turn for a number when the human switches joining in off meanwhile", async () => {
  says(codex, "One.");
  says(claude, "Two.");
  const numbers = gate();
  for (const agent of [codex, claude]) {
    const { script } = agent;
    agent.script = async (tools) => {
      await numbers.opened;
      return script(tools);
    };
  }
  start({ open: true, maxTurns: 9, minConfidence: 0.1 });
  thread.post("The list is slow.", { to: [] });
  await working(claude);
  change({ maxTurns: 9 });
  numbers.open();
  await rest();
  expect(turns).toEqual([]);
  expect(discussion()).toMatchObject({ status: "active", turnsUsed: 0 });
});

it.each([
  ["on", {}, { open: true }],
  ["off", { open: true }, {}],
])(
  "counts a turn once when the human switches joining in %s meanwhile",
  async (_how, before, after) => {
    says(codex, "@claude is that right?");
    says(claude, "Yes.");
    const release = hold(claude);
    start({ ...before, maxTurns: 9 });
    thread.post("@codex begin.");
    await working(claude);
    change({ ...after, maxTurns: 9 });
    release();
    await rest();
    expect(turns.slice(0, 2)).toEqual(["codex", "claude"]);
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 1 });
  },
);

describe("the settings", () => {
  it.each([
    [{ maxTurns: 0 }, "Choose between 1 and 50 turns."],
    [{ maxTurns: 51 }, "Choose between 1 and 50 turns."],
    [{ maxTurns: 3, tokenBudget: 0 }, "A token budget must be more than zero."],
    [{ maxTurns: 3, minConfidence: 1.1 }, "Choose a number from 0 to 1."],
  ])("stay as they are when %j makes no sense", (settings, reason) => {
    start({ maxTurns: 5 });
    const before = discussion();
    expect(() => change(settings)).toThrow(reason);
    expect(discussion()).toEqual(before);
  });

  it("cannot change when no discussion is going on", () => {
    expect(() => change({ maxTurns: 5 })).toThrow("No discussion is running.");
    start({ maxTurns: 5 });
    hub.discuss(thread.id, { action: "stop" });
    expect(() => change({ maxTurns: 5 })).toThrow("No discussion is running.");
  });
});
