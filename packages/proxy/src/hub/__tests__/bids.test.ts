/** Several agents could speak, and the one that wants it most does. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "../../adapters/types.js";
import type { Discussion } from "../../contract/index.js";
import {
  CuttableLink,
  gate,
  HubLab,
  TestClient,
  ThreadUnderTest,
} from "../../testing/hub-harness.js";
import { picture, upload } from "../../testing/pictures.js";
import {
  isBid,
  ScriptedAdapter,
  type AgentScript,
} from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
let agy: ScriptedAdapter;
let thread: ThreadUnderTest;
/** Who had a turn to speak, in order. */
let turns: string[];

const invite = (adapterId: string) => ({
  environmentId: "local",
  adapterId,
  access: "edit" as const,
});

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  agy = new ScriptedAdapter({ id: "agy", name: "Antigravity" });
  ({ hub } = await lab.start({ local: [codex, claude, agy] }));
  turns = [];
  for (const agent of [codex, claude, agy]) wants(agent, []);
  const { thread: created } = await hub.create({
    agents: ["codex", "claude", "agy"].map(invite),
  });
  thread = new ThreadUnderTest(hub, created.id);
});

afterEach(() => lab.dispose());

/**
 * Gives an agent one number for each time that Porta asks how much it wants to
 * speak, and one answer for each turn. After that, it has nothing to say.
 */
function wants(
  agent: ScriptedAdapter,
  numbers: number[],
  ...answers: string[]
): void {
  agent.script = ({ prompt }) => {
    if (isBid(prompt)) return `Confidence: ${numbers.shift() ?? 0}`;
    turns.push(agent.id);
    return answers.shift() ?? "[pass]";
  };
}

/** Lets an agent think about its number until the returned function is called. */
function hold(agent: ScriptedAdapter): () => void {
  const { script } = agent;
  const { opened, open: release } = gate();
  agent.script = async (tools) => {
    if (isBid(tools.prompt)) {
      tools.write("Confidence: ");
      await Promise.race([opened, untilStopped(tools)]);
    }
    return script(tools);
  };
  return release;
}

const untilStopped = ({ signal }: Parameters<AgentScript>[0]) =>
  new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(new Error("canceled"))),
  );

const fails: AgentScript = () => {
  throw new Error("Out of credit");
};

const open = (
  more: {
    maxTurns?: number;
    tokenBudget?: number;
    minConfidence?: number;
  } = {},
) =>
  hub.discuss(thread.id, {
    action: "start",
    open: true,
    maxTurns: 10,
    ...more,
  });
const discussion = (): Discussion => thread.snapshot.thread.discussion!;

const handleOf = (id: string) =>
  thread.snapshot.thread.participants.find((person) => person.id === id)!
    .handle;

describe("a goal with different speaking policies", () => {
  const goal = "Finish the cache";
  it("opens the floor again after a progress check finds work to do", async () => {
    wants(
      codex,
      [0.1],
      "The eviction policy needs testing.\nGoal: continue",
      "Verified using two keys.\nGoal: verified",
    );
    wants(claude, [0.2, 0.4]);
    wants(agy, [0.1, 0.9], "I added eviction coverage.\nGoal: ready");
    hub.discuss(thread.id, {
      action: "start",
      open: true,
      goal,
      minConfidence: 0.5,
    });
    await thread.settled();
    expect(turns).toEqual(["codex", "agy", "codex"]);
    expect(thread.runs.filter((r) => !r.bid).map((r) => r.goalStep)).toEqual([
      "progress",
      undefined,
      "verify",
    ]);
    expect(codex.started[1].prompt).toContain(
      "Check progress against the goal",
    );
    expect(discussion().endReason).toBe("goal_verified");
  });

  it("does not send a stopped checkpoint straight back to the same agent", async () => {
    codex.script = (tools) =>
      isBid(tools.prompt) ? "0" : untilStopped(tools).then(() => "");
    wants(claude, [], "The folder is unavailable.\nGoal: blocked");
    hub.discuss(thread.id, {
      action: "start",
      goal,
      open: true,
      minConfidence: 1,
    });
    await thread.waitFor(() =>
      expect(thread.runs.at(-1)).toMatchObject({
        goalStep: "progress",
        status: "running",
      }),
    );
    await hub.cancelRun(thread.id, thread.runs.at(-1)!.id);
    await thread.settled();
    expect(turns).toEqual(["claude"]);
    expect(discussion()).toMatchObject({
      status: "paused",
      note: expect.stringMatching(/needs your help/),
    });
  });

  it("keeps late invitees out of bids and checks, even when they are mentioned", async () => {
    wants(codex, [], "Please check, @claude.\nGoal: ready");
    wants(claude, [], "Verified locally.\nGoal: verified");
    const release = hold(agy);
    hub.discuss(thread.id, {
      action: "start",
      goal,
      open: true,
      minConfidence: 1,
    });
    await thread.waitFor(() => expect(agy.started).toHaveLength(1));
    const late = await hub.invite(thread.id, {
      ...invite("claude"),
      share: { mode: "none" },
    });
    release();
    await thread.settled();
    expect(thread.runs.some((r) => r.participantId === late.id)).toBe(false);
    expect(discussion().endReason).toBe("goal_verified");
  });

  it("lets the highest bidder lead, discusses normally and checks progress only on silence", async () => {
    wants(codex, [0.2, 0.1, 0.1], "Fixed the race.\nGoal: ready");
    wants(
      claude,
      [0.9, 0.1],
      "How about a map?",
      "Checked the implementation.\nGoal: verified",
    );
    wants(agy, [0.4, 0.8], "That leaves a race.");
    hub.discuss(thread.id, {
      action: "start",
      open: true,
      goal,
      minConfidence: 0.5,
    });
    await thread.settled();
    const spoken = thread.runs.filter((r) => !r.bid);
    expect(turns).toEqual(["claude", "agy", "codex", "claude"]);
    expect(spoken.map((r) => r.goalStep)).toEqual([
      undefined,
      undefined,
      "progress",
      "verify",
    ]);
    expect(
      thread.runs.filter((r) => r.bid).every((r) => r.access === "ask"),
    ).toBe(true);
    expect(claude.started[0].prompt).toContain("How much do you want to speak");
    expect(claude.started[0].prompt).not.toContain(
      "Work toward the user's goal now",
    );
    expect(claude.started[1].prompt).toContain("Discuss trade-offs");
    expect(claude.started[1].context).toContain(goal);
    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "goal_verified",
    });
  });
  it.each([false, true])(
    "routes real questions before fallback work (open=%s)",
    async (isOpen) => {
      wants(
        codex,
        [],
        "@agy can you reproduce it?",
        "Confirmed with tests.\nGoal: verified",
      );
      wants(agy, [], "Reproduced and fixed.\nGoal: ready");
      hub.discuss(thread.id, {
        action: "start",
        open: isOpen,
        goal,
        minConfidence: 1,
      });
      await thread.settled();
      expect(turns).toEqual(["codex", "agy", "codex"]);
      expect(discussion().endReason).toBe("goal_verified");
    },
  );
  it("takes turns in order with a goal even when someone mentions the third agent", async () => {
    wants(codex, [], "@agy there's a bug.\nGoal: continue");
    wants(claude, [], "Repaired it.\nGoal: ready");
    wants(agy, [], "Checked the change.\nGoal: verified");
    hub.discuss(thread.id, { action: "start", roundRobin: true, goal });
    await thread.settled();
    expect(turns).toEqual(["codex", "claude", "agy"]);
    expect(discussion().endReason).toBe("goal_verified");
  });
  it("can rotate without a goal and rest after everyone passes", async () => {
    wants(codex, [], "@agy A proposal.");
    wants(claude, [], "One change.");
    hub.discuss(thread.id, { action: "start", roundRobin: true, maxTurns: 8 });
    await thread.ask("@codex begin.");
    expect(turns).toEqual(["codex", "claude", "agy", "codex"]);
    expect(thread.runs.some((r) => r.bid)).toBe(false);
    expect(discussion().status).toBe("active");
  });
});
const bidsOf = (handle?: string) =>
  thread.runs.filter(
    ({ bid, participantId }) =>
      bid && (!handle || handleOf(participantId) === handle),
  );
/** What came in when Porta asked how much they want to speak, in order. */
const numbers = () =>
  bidsOf().map(
    ({ participantId, bid }) => `${handleOf(participantId)} ${bid!.confidence}`,
  );

/** Long enough for a turn that must not happen. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 40));
/** Until nobody has anything to add. */
const rest = async () => {
  await quiet();
  await thread.settled();
};
/** Asks nobody in particular. */
const askAll = async (text: string) => {
  await thread.ask(text, { to: [] });
  await rest();
};
const started = (count: number) =>
  thread.waitFor(() =>
    expect([codex, claude, agy].flatMap((agent) => agent.started)).toHaveLength(
      count,
    ),
  );

describe("several agents that could speak", () => {
  it.each([true, false])(
    "respects a lowered turn limit even with a winner (paused: %s)",
    async (paused) => {
      wants(codex, [0.2], "First.", "Too late.");
      wants(claude, [0.9], "Second.");
      wants(agy, [0.2, 0.2]);
      open({ minConfidence: 0.8 });
      await thread.ask("@codex begin.");
      await rest();
      expect(discussion().turnsUsed).toBe(1);
      if (paused) hub.discuss(thread.id, { action: "pause" });
      hub.discuss(thread.id, {
        action: "change",
        open: true,
        maxTurns: 1,
        minConfidence: 0.1,
      });
      if (paused) hub.discuss(thread.id, { action: "resume" });
      await rest();
      expect(turns).toEqual(["codex", "claude"]);
      expect(discussion().turnsUsed).toBe(1);
      hub.discuss(thread.id, {
        action: "change",
        open: true,
        maxTurns: 2,
        minConfidence: 0.1,
      });
      await rest();
      expect(discussion().turnsUsed).toBe(2);
    },
  );

  it("say at once how much they want to, and the highest number goes first", async () => {
    wants(codex, [0.4]);
    wants(claude, [0.9], "I have an idea.");
    wants(agy, [0.6]);
    const release = [codex, claude, agy].map(hold);
    const client = new TestClient(hub, thread.id).connect();
    open();
    thread.post("The tests are slow.", { to: [] });
    await started(3);
    release[0]();
    release[1]();
    await quiet();
    expect(numbers()).toEqual(["codex 0.4", "claude 0.9", "agy undefined"]);
    expect(turns).toEqual([]);

    release[2]();
    await rest();
    expect(turns).toEqual(["claude"]);
    expect(thread.transcript).toEqual([
      "You: The tests are slow.",
      "Claude Code: I have an idea.",
    ]);
    // The others may have something to say to that.
    expect(numbers().slice(3)).toEqual(["codex 0", "agy 0"]);
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 1 });
    expect(discussion().tokensUsed).toBeGreaterThan(0);
    const drafts = client.frames.flatMap((frame) =>
      frame.type === "draft" ? [frame.text] : [],
    );
    expect(drafts.join()).not.toContain("Confidence");
  });

  it("take turns when they want it as much", async () => {
    wants(codex, [0.5, 0.5], "One.", "Four.");
    wants(claude, [0.5], "Two.");
    wants(agy, [0.5, 0.5], "Three.");
    open();
    await thread.ask("@codex begin.");
    await rest();
    // Antigravity has said twice how much it wants to, but it never spoke.
    expect(turns.slice(0, 4)).toEqual(["codex", "claude", "agy", "codex"]);
  });

  it("stay silent when nobody wants it much", async () => {
    wants(codex, [0.2], "Hm.");
    claude.script = () => "[pass]";
    open();
    await askAll("Thanks.");
    expect(turns).toEqual([]);
    expect(numbers()).toEqual(["codex 0.2", "claude 0", "agy 0"]);
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 0 });
  });

  it.each([
    [0.5, []],
    [0.4, ["codex"]],
    [0, ["codex", "claude", "agy"]],
  ])(
    "speak from the number on that the human has set: %d",
    async (minConfidence, expected) => {
      wants(codex, [0.4]);
      open({ minConfidence });
      await askAll("The list is slow.");
      expect(turns).toEqual(expected);
      expect(discussion()).toMatchObject({ minConfidence });
    },
  );

  it("speak at once when the human lowers the number", async () => {
    wants(codex, [0.2], "Then I say it anyway.");
    open();
    await askAll("The list is slow.");
    expect(turns).toEqual([]);

    open({ minConfidence: 0.1 });
    await rest();
    expect(turns).toEqual(["codex"]);
    // Nobody had to say again how much they want to speak about the question.
    expect(numbers().slice(0, 3)).toEqual(["codex 0.2", "claude 0", "agy 0"]);
  });

  it.each([-0.1, 1.1])("do not take %d for a number", (minConfidence) => {
    expect(() => open({ minConfidence })).toThrow(
      "Choose a number from 0 to 1.",
    );
  });

  it.each(["passes", "fails"])(
    "go on with the next number when the first one %s",
    async (how) => {
      wants(codex, [0.9]);
      if (how === "fails") {
        const { script } = codex;
        codex.script = (tools) => (isBid(tools.prompt) ? script : fails)(tools);
      }
      wants(claude, [0.3], "A cache is missing.");
      wants(agy, [0.2]);
      open();
      await askAll("The list is slow.");
      expect(thread.transcript.slice(1)).toEqual([
        "Claude Code: A cache is missing.",
      ]);
      // Whoever fails is left out until the human writes again. Antigravity
      // still has to meet the minimum, even when nobody competes.
      expect(bidsOf("codex")).toHaveLength(how === "fails" ? 1 : 2);
      expect(bidsOf("agy")).toHaveLength(2);
    },
  );

  it("do not get again what they have just read", async () => {
    wants(claude, [0.9], "It is the third row.");
    open();
    await thread.ask("What is wrong here?", {
      to: [],
      images: upload(picture("plan")),
    });
    await rest();
    const [bid, turn] = claude.started;
    expect(claude.prompts[0]).toContain("What is wrong here?");
    expect(bid.images).toHaveLength(1);
    expect(claude.prompts[1]).not.toContain("What is wrong here?");
    expect(claude.prompts[1]).toContain("Respond to message 1.");
    expect(turn.images).toBeUndefined();
    expect(thread.message("third row").replyTo).toEqual({
      messageId: thread.message("What is wrong").id,
    });
  });

  it("go on without those that fail or work elsewhere, until the human writes again", async () => {
    open();
    await askAll("Hello.");
    const [session] = codex.sessions.values();
    session.isInUse = true;
    claude.script = fails;
    wants(agy, [0.7], "I can.");
    await askAll("Who can help?");
    expect(turns).toEqual(["agy"]);
    // Nobody is left to say anything to Antigravity.
    const round = bidsOf().slice(3);
    expect(round).toMatchObject([
      { status: "failed", error: { code: "session_busy" } },
      { status: "failed", error: { message: "Out of credit" } },
      { status: "completed", bid: { confidence: 0.7 } },
    ]);
    expect(round.slice(0, 2).map(({ bid }) => bid)).toEqual([{}, {}]);

    session.isInUse = false;
    wants(claude, [0.6], "So can I.");
    await askAll("Who else?");
    expect(turns[1]).toBe("claude");
  });

  it("start over with what the human writes meanwhile", async () => {
    wants(codex, [0.9, 0.2], "To the first.");
    wants(claude, [0.2, 0.8], "To the second.");
    const release = hold(claude);
    open();
    thread.post("The first.", { to: [] });
    await started(3);
    thread.post("Forget it. The second.", { to: [] });
    release();
    await rest();
    expect(thread.transcript).toEqual([
      "You: The first.",
      "You: Forget it. The second.",
      "Claude Code: To the second.",
    ]);
    const messageId = thread.message("The second.").id;
    expect(thread.message("To the second.").replyTo).toEqual({ messageId });
  });

  it("wait for the one that somebody speaks to", async () => {
    wants(codex, [0.8, 0.9], "@codex is me. @agy what do you say?", "I see.");
    wants(claude, [0.7, 0.6], "Me first!");
    wants(agy, [0], "Not much.");
    open();
    await askAll("What do you say?");
    expect(turns.slice(0, 3)).toEqual(["codex", "agy", "codex"]);
    const asked = thread.runs.filter(({ bid }) => !bid)[1];
    expect(asked.optional).toBeUndefined();
    expect(asked.bid).toBeUndefined();
  });

  it.each(["the same", "a new"])(
    "still have to answer a question that they could only say a number to, in %s discussion",
    async (which) => {
      open();
      await askAll("Hello.");
      // Porta takes a while to look at Claude's session, before it asks for a number.
      const looked = gate();
      const { readSession } = claude;
      claude.readSession = async (...args) => {
        await looked.opened;
        return readSession.apply(claude, args);
      };
      wants(codex, [], "@claude what do you think?");
      wants(claude, [0.1], "I like it.");
      const release = hold(claude);
      thread.post("Here is my plan.", { to: [] });
      thread.post("@codex go on.");
      await thread.waitFor(() =>
        expect(thread.transcript.at(-1)).toContain("what do you think?"),
      );
      looked.open();
      await thread.waitFor(() => expect(claude.started).toHaveLength(2));
      expect(isBid(claude.prompts[1])).toBe(true);
      expect(claude.prompts[1]).toContain("what do you think?");

      if (which === "a new") hub.discuss(thread.id, { action: "pause" });
      release();
      await rest();
      if (which === "a new") open();
      await rest();
      expect(thread.transcript.at(-1)).toBe("Claude Code: I like it.");
    },
  );

  it("do not begin at the limit of turns", async () => {
    wants(codex, [0.9, 0.9], "One.", "Three.");
    wants(claude, [0.8, 0.8], "Two.", "Four.");
    open({ maxTurns: 1 });
    await askAll("Count.");
    expect(turns).toEqual(["codex"]);
    expect(numbers()).toHaveLength(3);
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 1 });
  });

  it("still answer once when their numbers use up the budget", async () => {
    for (const agent of [codex, claude, agy]) {
      agent.script = ({ prompt, usage }) => {
        usage({ inputTokens: 990, outputTokens: 10, totalTokens: 1_000 });
        return isBid(prompt) ? "Confidence: 0.9" : `${agent.id} can.`;
      };
    }
    open({ tokenBudget: 2_500 });
    await askAll("Who can help?");
    expect(discussion()).toMatchObject({ tokensUsed: 4_000, turnsUsed: 1 });
    await askAll("Who else?");
    expect(thread.transcript).toEqual([
      "You: Who can help?",
      "Codex: codex can.",
      "You: Who else?",
      "Claude Code: claude can.",
    ]);
  });
});

describe("the human", () => {
  /** Codex and Claude have said a number. Antigravity still thinks about it. */
  let release: () => void;
  beforeEach(async () => {
    wants(codex, [0.8], "Use a map.");
    wants(claude, [0.6], "Use a list.");
    release = hold(agy);
    open();
    thread.post("What do you say?", { to: [] });
    await thread.waitFor(() =>
      expect(numbers()).toEqual(["codex 0.8", "claude 0.6", "agy undefined"]),
    );
  });

  it("can pause them, and goes on where they were", async () => {
    hub.discuss(thread.id, { action: "pause" });
    release();
    await rest();
    expect(turns).toEqual([]);
    hub.discuss(thread.id, { action: "resume" });
    await rest();
    expect(turns[0]).toBe("codex");
    expect(bidsOf("codex")).toHaveLength(1);
  });

  it("can stop a single bid without pausing the other agents", async () => {
    wants(codex, [0.5], "Use a map.");
    wants(claude, [0.6], "Use a list.");
    await hub.cancelRun(thread.id, bidsOf("agy")[0].id);
    await rest();
    expect(discussion().status).toBe("active");
    expect(turns).toEqual(["codex", "claude", "codex"]);
    expect(bidsOf("agy")).toMatchObject([{ status: "canceled", bid: {} }]);
  });

  it("can stop them all", async () => {
    hub.discuss(thread.id, { action: "stop" });
    await rest();
    expect(turns).toEqual([]);
    expect(bidsOf("agy")).toMatchObject([{ status: "canceled" }]);
  });

  it("can remove one of them", async () => {
    wants(codex, [0.5], "Use a map.");
    wants(claude, [0.6], "Use a list.");
    await hub.removeParticipant(thread.id, thread.participant("agy"));
    await rest();
    expect(discussion().status).toBe("active");
    expect(turns).toEqual(["codex", "claude", "codex"]);
  });

  it("can remove the one that wants it most", async () => {
    await hub.removeParticipant(thread.id, thread.participant("codex"));
    release();
    await rest();
    expect(turns[0]).toBe("claude");
  });

  it("can invite another one, which speaks after that", async () => {
    await hub.invite(thread.id, { ...invite("codex"), share: { mode: "all" } });
    await quiet();
    expect(codex.started).toHaveLength(1);
    wants(codex, [0], "Use a map.");
    release();
    await rest();
    expect(turns[0]).toBe("codex");
    expect(bidsOf("codex-2")).toHaveLength(1);
  });

  it("can ask one again that failed, and then it may speak at once", async () => {
    agy.script = fails;
    release();
    await thread.ask("And now?", { to: [] });
    await rest();
    const failed = bidsOf("agy").at(-1)!;
    expect(failed.status).toBe("failed");
    const seen = thread.transcript.length;
    agy.script = ({ prompt }) => (isBid(prompt) ? "0" : "I am back.");
    const retry = hub.retryRun(thread.id, failed.id);
    expect(retry.bid).toBeUndefined();
    await rest();
    expect(agy.prompts.at(-1)).toContain("reply only with [pass]");
    expect(thread.transcript[seen]).toBe("Antigravity: I am back.");
  });
});

it("a question of the human takes the place of a number that nobody asked for yet", async () => {
  wants(claude, [0.1], "Sure.");
  open();
  thread.post("The tests are slow.", { to: [] });
  thread.post("@claude can you fix them?");
  await rest();
  expect(claude.started).toMatchObject([{ access: "edit" }]);
  expect(thread.transcript).toContain("Claude Code: Sure.");
  expect(bidsOf("claude")).toEqual([]);
});

describe("a message of the human for nobody in particular", () => {
  const NOBODY = /nobody asked you/i;

  it("asks whoever speaks to it, but nobody that only gives a number", async () => {
    wants(claude, [0.9], "Done.");
    wants(agy, [0, 0.8], "It is not.");
    open();
    await askAll("Please fix it.");
    const [bid, turn] = claude.started;
    expect(bid).toMatchObject({ access: "ask", unasked: true });
    expect(turn.access).toBe("edit");
    expect(turn.unasked).toBeUndefined();
    expect(claude.prompts[1]).not.toMatch(NOBODY);
    expect(claude.prompts[1]).toContain("reply only with [pass]");

    // Nobody has asked for what is said to Claude's answer.
    const reaction = agy.started.at(-1)!;
    expect(turns).toEqual(["claude", "agy", ...turns.slice(2)]);
    expect(reaction).toMatchObject({ access: "ask", unasked: true });
    expect(agy.prompts.at(-1)).toMatch(NOBODY);
    expect(agy.prompts.at(-1)).toContain("Respond to message 2.");
  });

  it("asks the only one that has not read it after its number", async () => {
    open();
    await askAll("Please fix it.");
    wants(codex, [0.9], "Done.");
    await hub.invite(thread.id, { ...invite("codex"), share: { mode: "all" } });
    await rest();
    expect(bidsOf("codex-2")).toHaveLength(1);
    expect(thread.transcript).toEqual([
      "You: Please fix it.",
      "Codex 2: Done.",
    ]);
    expect(codex.started[1]).toMatchObject({ access: "ask", unasked: true });
    expect(codex.started[2].access).toBe("edit");
    expect(codex.started[2].unasked).toBeUndefined();
    expect(codex.prompts[2]).not.toMatch(NOBODY);
    expect(codex.prompts[1]).toContain("Please fix it.");
    expect(codex.prompts[2]).toContain("Respond to message 1.");
  });

  it.each([
    ["an answer", "The cache is ready."],
    ["more than fits into a prompt", "x".repeat(250_000)],
  ])("is still open after an agent at work has said %s", async (_, said) => {
    const working = gate();
    codex.script = async ({ prompt }) => {
      if (isBid(prompt)) return "0.2";
      await working.opened;
      return said;
    };
    wants(claude, [0.9], "Fixed.");
    open();
    thread.post("@codex build the cache.");
    await started(1);
    thread.post("Can somebody fix the tests?", { to: [] });
    working.open();
    await rest();
    const question = thread.message("Can somebody");
    expect(bidsOf().slice(0, 3)).toMatchObject(
      Array(3).fill({ triggerId: question.id }),
    );
    expect(thread.message("Fixed.").replyTo).toEqual({
      messageId: question.id,
    });
    expect(claude.prompts[1]).toContain("Respond to message 2.");
    expect(claude.prompts[1]).not.toMatch(NOBODY);
    // What it does can be about Codex's answer just as well.
    expect(claude.started[1]).toMatchObject({ access: "ask", unasked: true });
  });

  it("is still open when an answer to it was cut off", async () => {
    codex.script = ({ prompt, write }) => {
      if (isBid(prompt)) return "0.9";
      write("You could");
      throw new Error("Out of credit");
    };
    wants(claude, [0.5, 0.5], "Done.");
    open();
    await askAll("Please fix it.");
    expect(thread.transcript.slice(1)).toEqual([
      "Codex: You could",
      "Claude Code: Done.",
    ]);
    expect(claude.started[2].access).toBe("ask");
    expect(thread.message("Done.").replyTo).toEqual({
      messageId: thread.message("Please fix it.").id,
    });
    // Whoever has read it with its first number does not get it again.
    for (const agent of [claude, agy])
      expect(agent.prompts.slice(1).join()).not.toContain("Please fix it.");
  });

  it("is not asked again of an agent that has passed or dealt with it", async () => {
    const working = gate();
    codex.script = async ({ prompt }) => {
      if (isBid(prompt)) return "0";
      await working.opened;
      wants(codex, [], "It is right now.");
      return "The cache is ready. @claude is the key right?";
    };
    wants(
      claude,
      [0.5],
      "Yes, and I have corrected the plan. @codex check it.",
      "The key is long.",
    );
    wants(agy, [0.8, 0.8]);
    open();
    thread.post("@codex build the cache.");
    await started(1);
    thread.post("Can somebody correct the plan in this picture?", {
      to: [],
      images: upload(picture("plan")),
    });
    working.open();
    await rest();
    expect(thread.transcript.slice(2)).toEqual([
      "Codex: The cache is ready. @claude is the key right?",
      "Claude Code: Yes, and I have corrected the plan. @codex check it.",
      "Codex: It is right now.",
      "Claude Code: The key is long.",
    ]);
    const [question, right, long] = [1, 4, 5].map(
      (at) => thread.snapshot.messages[at],
    );
    const triggersOf = (handle: string) =>
      thread.runs
        .filter(({ participantId }) => handleOf(participantId) === handle)
        .map(({ triggerId, bid }) => [bid ? "bid" : "turn", triggerId]);
    // It has corrected the plan along with the answer to Codex.
    expect(triggersOf("claude").slice(1)).toEqual([
      ["bid", right.id],
      ["turn", right.id],
    ]);
    expect(claude.started.at(-1)!.images).toBeUndefined();
    // Antigravity has nothing to say to it after all.
    expect(triggersOf("agy")).toEqual([
      ["bid", question.id],
      ["turn", question.id],
      ["bid", long.id],
      ["turn", long.id],
    ]);
  });

  it("does not come back for an agent that joins after the answer", async () => {
    wants(claude, [0.9], "Fixed.");
    open();
    await askAll("Please fix it.");
    await hub.invite(thread.id, { ...invite("codex"), share: { mode: "all" } });
    await rest();
    const [turn] = codex.started.slice(-1);
    expect(codex.prompts.at(-1)).toContain("Please fix it.");
    expect(bidsOf("codex-2")).toHaveLength(1);
    expect(turn).toMatchObject({ access: "ask", unasked: true });
  });

  it("is not one to an agent that may not read it", async () => {
    const working = gate();
    codex.script = async () => {
      await working.opened;
      codex.script = () => "[pass]";
      return "The cache is ready.";
    };
    open();
    thread.post("@codex build the cache.");
    await started(1);
    thread.post("Can somebody fix the tests?", { to: [] });
    await hub.invite(thread.id, {
      ...invite("codex"),
      share: { mode: "none" },
    });
    working.open();
    await rest();
    const [turn] = thread.runs.filter(
      ({ participantId }) => handleOf(participantId) === "codex-2",
    );
    const answer = thread.message("The cache is ready.");
    expect(turn).toMatchObject({ triggerId: answer.id });
    expect(codex.prompts.join().split("Can somebody")).toHaveLength(2);
  });

  it("can change before the chosen agent begins", async () => {
    wants(codex, [0.9], "A summary.");
    // Porta takes a moment to look at Codex's session before its turn.
    const { readSession } = codex;
    codex.readSession = async (...args) => {
      codex.readSession = readSession;
      thread.post("Forget it. Please write a summary.", { to: [] });
      return readSession.apply(codex, args);
    };
    open();
    await askAll("How do we cache this?");
    expect(codex.prompts[1]).toContain("Any agent can answer message 2");
    expect(codex.started[1].access).toBe("edit");
    const { id } = thread.message("Forget it.");
    expect(thread.message("A summary.").replyTo).toEqual({ messageId: id });
  });

  it.each([
    "before they talk to each other",
    "while only those answer that are asked",
    "while they pause",
  ])("asks nobody when it was written %s", async (when) => {
    if (when.includes("asked"))
      hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    if (when === "while they pause") {
      open();
      hub.discuss(thread.id, { action: "pause" });
    }
    thread.post("We could delete the old folder.", { to: [] });
    wants(claude, [0.9], "Yes, we could.");
    if (when === "while they pause")
      hub.discuss(thread.id, { action: "resume" });
    else open();
    await rest();
    expect(thread.message("old folder").toAnybody).toBeUndefined();
    expect(turns).toEqual(["claude", ...turns.slice(1)]);
    expect(claude.started[1]).toMatchObject({ access: "ask", unasked: true });
    expect(claude.prompts[1]).toMatch(NOBODY);
  });

  it("is not one to an agent that could not answer it", async () => {
    codex.script = fails;
    wants(claude, [0.9], "I can look at it.");
    open();
    await thread.ask("@codex fix it.");
    await rest();
    expect(turns).toEqual(["claude", ...turns.slice(1)]);
    expect(claude.started[1]).toMatchObject({ access: "ask", unasked: true });
  });
});

describe("numbers about an answer", () => {
  it("are not asked for again and again when its end comes late", async () => {
    hub.stop();
    const link = new CuttableLink(codex);
    const { hub: next, directory } = await lab.start({
      local: [link, claude, agy],
    });
    hub = next;
    thread = new ThreadUnderTest(hub, thread.id);
    const looked = gate();
    codex.script = async ({ prompt, write }) => {
      if (isBid(prompt)) return "0";
      write("The cache is ready.");
      await looked.opened;
      return "The cache is ready.";
    };
    open();
    thread.post("@codex build the cache.");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    thread.post("Thanks, I am off for lunch.", { to: [] });
    link.cut();
    await rest();
    const before = bidsOf("claude").length;

    looked.open();
    link.restore();
    directory.announce("local");
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("completed"));
    await rest();
    // The others had read all of it.
    expect(bidsOf("claude")).toHaveLength(before);
    expect(turns).toEqual([]);
  });

  it("do not count any more when the answer is completed", async () => {
    hub.stop();
    const link = new CuttableLink(claude);
    const { hub: next, directory } = await lab.start({
      local: [codex, link, agy],
    });
    hub = next;
    thread = new ThreadUnderTest(hub, thread.id);
    const looked = gate();
    claude.script = async ({ write }) => {
      write("It will");
      await looked.opened;
      return "It will grow forever.";
    };
    wants(codex, [0.2, 0.9], "Then I add a limit.");
    wants(agy, [0.1]);
    open();
    thread.post("@claude how do we cache this?");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    link.cut();
    await rest();
    expect(numbers()).toEqual(["codex 0.2", "agy 0.1"]);

    looked.open();
    link.restore();
    directory.announce("local");
    await thread.waitFor(() =>
      expect(thread.transcript).toContain("Codex: Then I add a limit."),
    );
    expect(numbers().slice(2, 4)).toEqual(["codex 0.9", "agy 0"]);
  });
});

describe("a restart of Porta", () => {
  const restart = async (toClaude: AgentAdapter = claude) => {
    hub.stop();
    const next = await lab.start({ local: [codex, toClaude, agy] });
    ({ hub } = next);
    thread = new ThreadUnderTest(hub, thread.id);
    return next.directory;
  };

  it("does not pin a fresh question to a resumed ballot that nobody won", async () => {
    open();
    thread.post("Previous question?", { to: [] });
    await restart();
    hub.discuss(thread.id, { action: "resumePrevious" });
    await rest();
    expect(turns).toEqual([]);
    wants(claude, [0.8], "New answer.");
    await thread.ask("New question?", { to: [] });
    expect(thread.transcript.at(-1)).toBe("Claude Code: New answer.");
    expect(discussion().resumeOfferId).toBeUndefined();
  });

  it.each(["restart", "newMessages"])(
    "remembers a winning bid even after an unrelated new ballot (%s)",
    async (action) => {
      wants(codex, [0.8], "Use a map.");
      wants(claude, [0.6]);
      open();
      const release = hold(agy);
      thread.post("What do you say?", { to: [] });
      await started(3);
      hub.discuss(thread.id, { action: "pause" });
      release();
      await rest();
      hub.discuss(thread.id, { action: "resume" });
      // Codex won, but the queued turn has not yet reached the agent.
      if (action === "restart") await restart();
      else {
        hub.discuss(thread.id, { action: "pause" });
        hub.discuss(thread.id, { action: "newMessages" });
        await rest();
      }
      expect(discussion()).toMatchObject({
        status: "active",
        restart: { offerId: expect.any(String) },
      });
      await thread.ask("Does anyone have news?", { to: [] });
      expect(turns).toEqual([]);
      hub.discuss(thread.id, { action: "resumePrevious" });
      await rest();
      expect(turns[0]).toBe("codex");
      expect(bidsOf("codex")).toHaveLength(2);
    },
  );

  it("while they think about it only asks how that ended", async () => {
    wants(codex, [0.4]);
    wants(claude, [0.7], "Use a list.");
    const release = [claude, agy].map(hold);
    open();
    thread.post("What do you say?", { to: [] });
    await started(3);
    await thread.waitFor(() =>
      expect(bidsOf().every(({ nativeTurnId }) => nativeTurnId)).toBe(true),
    );
    await restart();
    release.forEach((go) => go());
    await rest();
    expect(numbers()).toEqual(["codex 0.4", "claude 0.7", "agy 0"]);
    expect(discussion().status).toBe("active");
    hub.discuss(thread.id, { action: "resumePrevious" });
    await rest();
    expect(turns[0]).toBe("claude");
    expect(claude.started).toHaveLength(2);
  });

  it("is not needed to get a number that was lost with the connection", async () => {
    const link = new CuttableLink(claude);
    const directory = await restart(link);
    wants(claude, [0.9], "Use a list.");
    const release = hold(claude);
    open();
    thread.post("What do you say?", { to: [] });
    await started(3);
    await thread.waitFor(() =>
      expect(bidsOf("claude")[0].nativeTurnId).toBeDefined(),
    );
    link.cut();
    await rest();
    expect(bidsOf("claude")).toMatchObject([{ status: "interrupted" }]);
    expect(turns).toEqual([]);

    release();
    link.restore();
    directory.announce("local");
    await thread.waitFor(() =>
      expect(thread.transcript).toContain("Claude Code: Use a list."),
    );
    expect(bidsOf("claude")[0].bid).toEqual({ confidence: 0.9 });
  });
});

it("a number is no answer when the session is opened as a thread", async () => {
  wants(claude, [0.4, 0.9], "Sure.", "Use a list.");
  open();
  await askAll("What do you say?");
  await thread.ask("@claude your view?");
  const { agent } = thread.snapshot.thread.participants[2];
  hub.delete(thread.id);
  const { thread: again } = await hub.create({
    agents: [{ ...invite("claude"), nativeSessionId: agent!.nativeSessionId }],
  });
  expect(new ThreadUnderTest(hub, again.id).transcript).toEqual([
    "You: What do you say?",
    "Claude Code: Sure.",
    "You: @claude your view?",
    "Claude Code: Use a list.",
  ]);
});
