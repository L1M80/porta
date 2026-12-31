/** Agents that also speak up when nobody asked them. */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { AgentAdapter, SteerRequest } from "../../adapters/types.js";
import type { Discussion } from "../../contract/index.js";
import {
  CuttableLink,
  gate,
  HubLab,
  TestClient,
  ThreadUnderTest,
} from "../../testing/hub-harness.js";
import {
  isBid,
  ScriptedAdapter,
  type AgentScript,
  type ScriptTools,
} from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
let agy: ScriptedAdapter;
let thread: ThreadUnderTest;
/** Who had a turn, in order. */
let turns: string[];

const ref = (adapterId: string) => ({ environmentId: "local", adapterId });

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  agy = new ScriptedAdapter({ id: "agy", name: "Antigravity" });
  ({ hub } = await lab.start({ local: [codex, claude, agy] }));
  turns = [];
  for (const agent of [codex, claude, agy]) says(agent);
  const { thread: created } = await hub.create({
    agents: [
      { ...ref("codex"), access: "edit" },
      { ...ref("claude"), access: "edit" },
    ],
  });
  thread = new ThreadUnderTest(hub, created.id);
});

afterEach(() => lab.dispose());

/**
 * What an agent says in its turns. When there is nothing left, it passes, and
 * does not want to speak.
 */
function says(agent: ScriptedAdapter, ...answers: string[]): void {
  agent.script = ({ prompt }) => {
    if (isBid(prompt)) return answers.length > 0 ? "0.5" : "0.0";
    turns.push(agent.id);
    return answers.shift() ?? "[pass]";
  };
}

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
    // Exercise turns and passing without a minimum score.
    minConfidence: 0,
    maxTurns: 10,
    ...more,
  });
const discussion = (): Discussion => thread.snapshot.thread.discussion!;

/** Long enough for a turn that must not happen. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 40));

/** Until nobody has anything to add. */
const rest = async () => {
  await quiet();
  await thread.settled();
};
const ask = async (text: string, more = {}) => {
  await thread.ask(text, more);
  await rest();
};

const tokens = (totalTokens: number) => ({
  inputTokens: totalTokens,
  outputTokens: 0,
  totalTokens,
});

/** Works until it is stopped. */
const works: AgentScript = ({ signal }) =>
  new Promise((_, reject) => signal.addEventListener("abort", () => reject()));

describe("an open discussion", () => {
  it("feeds repeated Whoever updates to a voluntary speaker without forcing a reply", async () => {
    const release = gate();
    const steer = vi.fn(async (_request: SteerRequest) => true);
    claude.steer = steer;
    claude.script = async () => {
      await release.opened;
      return "[pass]";
    };
    says(codex, "A first idea.");
    open();
    thread.post("@codex start");
    await thread.waitFor(() => expect(thread.runs.at(-1)?.canSteer).toBe(true));
    const live = thread.runs.at(-1)!;
    expect(live).toMatchObject({ automatic: true, optional: true });
    const update = (text: string) =>
      thread.post(text, {
        to: [],
        followUp: { mode: "steer", runIds: [live.id] },
      });
    const a = update("I meant rows.");
    const b = update("Only new ones.");
    expect(b).toMatchObject({ toAnybody: true, to: [] });
    await thread.waitFor(() => expect(steer).toHaveBeenCalledTimes(2));
    expect(
      steer.mock.calls.map(([r]) => r.context?.split("\n").at(-1)),
    ).toEqual([a.text, b.text]);
    for (const [request] of steer.mock.calls) {
      expect(request.nativeTurnId).toBe(live.nativeTurnId);
      expect(request.context).toContain("from the user to any of you");
      expect(request.prompt).toBe("");
    }
    release.open();
    await rest();
    expect(thread.runs.find((r) => r.id === live.id)).toMatchObject({
      status: "completed",
      steers: [
        { messageId: a.id, status: "accepted" },
        { messageId: b.id, status: "accepted" },
      ],
    });
    expect(claude.started).toHaveLength(1);
    expect(thread.transcript.at(-1)).toBe("You: Only new ones.");
    expect(thread.runs.filter((r) => !r.automatic)).toHaveLength(1);
  });

  it("informs each visible worker independently and never assigns a refused update", async () => {
    const release = gate();
    const take = vi.fn(async () => true);
    const decline = vi.fn(async () => false);
    codex.steer = take;
    claude.steer = decline;
    for (const agent of [codex, claude]) {
      agent.script = async () => {
        await release.opened;
        return agent.started.length === 1 ? "Original." : "[pass]";
      };
    }
    open();
    thread.post("Both check.", {
      to: [thread.participant("codex"), thread.participant("claude")],
      parallel: true,
    });
    await thread.waitFor(() =>
      expect(thread.runs.filter((r) => r.canSteer)).toHaveLength(2),
    );
    const runIds = thread.runs.map((r) => r.id);
    thread.post("Stale.", {
      to: [],
      followUp: { mode: "steer", runIds: ["stale"] },
    });
    thread.post("No interruption.", {
      to: [],
      followUp: { mode: "interrupt", runIds },
    });
    const note = thread.post("New input.", {
      to: [],
      followUp: { mode: "steer", runIds },
    });
    await thread.waitFor(() => expect(decline).toHaveBeenCalledTimes(1));
    expect(take).toHaveBeenCalledTimes(1);
    expect(thread.runs).toHaveLength(2);
    release.open();
    await rest();
    const original = (agent: string) =>
      thread.runs.find((r) => r.participantId === thread.participant(agent))!;
    expect(original("codex").messageIds).toContain(note.id);
    expect(original("claude").missedMessageIds).toContain(note.id);
    expect(thread.runs.filter((r) => !r.automatic)).toHaveLength(2);
    expect(claude.prompts[1]).toContain(note.text);
  });

  it("does not act on a stale handoff after missing an open correction", async () => {
    const release = gate();
    codex.steer = async () => false;
    codex.script = async ({ prompt }) => {
      if (isBid(prompt)) return "0.0";
      await release.opened;
      return "@claude go ahead.";
    };
    open({ minConfidence: 0.3 });
    thread.post("@codex check");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeTruthy(),
    );
    thread.post("Actually, hold off.", {
      to: [],
      followUp: { mode: "steer", runIds: [thread.runs[0].id] },
    });
    release.open();
    await rest();
    expect(claude.prompts.length).toBeGreaterThan(0);
    expect(claude.prompts.every(isBid)).toBe(true);
    expect(discussion().waiting).toEqual([]);
  });

  it("does not send a silent note to an active worker", async () => {
    codex.steer = vi.fn(async () => true);
    const release = gate();
    codex.script = async () => {
      await release.opened;
      return "Done.";
    };
    thread.post("@codex start");
    await thread.waitFor(() => expect(thread.runs[0].canSteer).toBe(true));
    const note = thread.post("Note.", {
      to: [],
      followUp: { mode: "steer", runIds: [thread.runs[0].id] },
    });
    expect(note.toAnybody).toBeUndefined();
    release.open();
    await rest();
    expect(codex.steer).not.toHaveBeenCalled();
    expect(thread.runs).toHaveLength(1);
  });

  it("lets the others join in, until nobody has anything to add", async () => {
    says(codex, "Use a map.", "Good point. I add a limit.");
    says(claude, "It will grow forever.");
    open();
    await ask("@codex how do we cache this?");
    expect(thread.transcript).toEqual([
      "You: @codex how do we cache this?",
      "Codex: Use a map.",
      "Claude Code: It will grow forever.",
      "Codex: Good point. I add a limit.",
    ]);
    // Claude has read the last word on it, and Codex wrote it.
    expect(turns).toEqual(["codex", "claude", "codex", "claude"]);
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 2 });
  });

  it("stays on for the next message", async () => {
    open();
    says(codex, "One.", "Two.");
    await ask("@codex first?");
    await ask("@codex second?");
    expect(turns).toEqual(["codex", "claude", "codex", "claude"]);
  });

  it("starts with what the others have not read yet", async () => {
    says(codex, "Use a map.");
    says(claude, "It will grow forever.");
    await ask("@codex how do we cache this?");
    expect(turns).toEqual(["codex"]);
    open();
    await quiet();
    expect(turns).toEqual(["codex", "claude", "codex"]);
    expect(thread.transcript.at(-1)).toBe("Claude Code: It will grow forever.");
  });

  it("rests at the limit until the human writes again", async () => {
    let count = 0;
    codex.script = () => `Point ${++count}.`;
    claude.script = () => `Counterpoint ${++count}.`;
    open({ maxTurns: 3 });
    await ask("@codex begin.");
    expect(count).toBe(4); // One for the human, three for each other.
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 3 });
    await ask("@codex go on.");
    expect(count).toBe(8);
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 3 });
  });

  it("counts what it costs to pass, but not as something said", async () => {
    const costs =
      (text: string): AgentScript =>
      ({ usage }) => {
        usage({ inputTokens: 900, outputTokens: 100, totalTokens: 1_000 });
        return text;
      };
    codex.script = costs("More.");
    claude.script = costs("[pass]");
    open({ tokenBudget: 1_500 });
    await ask("@codex begin.");
    expect(discussion()).toMatchObject({ tokensUsed: 1_000, turnsUsed: 0 });
    claude.script = costs("Even more.");
    await ask("@codex go on.");
    // The budget is for each message. Codex's second answer used it up.
    expect(discussion()).toMatchObject({ tokensUsed: 2_000, turnsUsed: 2 });
    expect(discussion().status).toBe("active");
    await quiet();
    expect(claude.started).toHaveLength(2);
  });

  it("does not charge a new message for what a turn had used before it", async () => {
    const more = gate();
    let work!: ScriptTools;
    codex.script = () => "@claude have a look.";
    claude.script = async (tools) => {
      work = tools;
      tools.usage(tokens(9_000));
      await more.opened;
      return "[pass]";
    };
    open({ tokenBudget: 1_000 });
    thread.post("@codex begin.");
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));
    says(codex, "I see.");
    says(claude, "So do I.");
    thread.post("@codex and you?");
    work.usage(tokens(9_100));
    more.open();
    await rest();
    // With 9,100 of 1,000 tokens, Claude could not say anything to it.
    expect(thread.transcript.at(-1)).toBe("Claude Code: So do I.");
    expect(discussion().tokensUsed).toBeLessThan(1_000);
  });

  describe("offers an answer that was cut off", () => {
    /** Claude's answer breaks off, and Codex reads what there is of it. */
    async function cutOff(before: string, all: string) {
      hub.stop();
      const link = new CuttableLink(claude);
      const started = await lab.start({ local: [codex, link] });
      ({ hub } = started);
      thread = new ThreadUnderTest(hub, thread.id);
      const looked = gate();
      claude.script = async ({ write }) => {
        turns.push("claude");
        write(before);
        await looked.opened;
        return all;
      };
      open();
      thread.post("@claude how do we cache this?");
      await thread.waitFor(() =>
        expect(thread.snapshot.drafts).toHaveLength(1),
      );
      link.cut();
      await rest();
      expect(thread.transcript.at(-1)).toBe(`Claude Code: ${before}`);
      expect(turns).toEqual(["claude", "codex"]);
      return async () => {
        looked.open();
        link.restore();
        started.directory.announce("local");
        await thread.waitFor(() =>
          expect(thread.snapshot.messages.at(-1)).toMatchObject({
            text: all,
            status: "complete",
          }),
        );
        await rest();
      };
    }

    it.each(["", ", also while the clock is set back"])(
      "once more when it is complete%s",
      async (and) => {
        if (and) {
          vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
          const clock = setInterval(
            () => vi.setSystemTime(Date.now() - 1_000),
            1,
          );
          onTestFinished(() => {
            clearInterval(clock);
            vi.useRealTimers();
          });
        }
        const complete = await cutOff("It will", "It will grow forever.");
        await complete();
        expect(turns).toEqual(["claude", "codex", "codex"]);
        expect(codex.prompts.at(-1)).toContain("It will grow forever.");
      },
    );

    it("not once more when nothing was missing", async () => {
      const complete = await cutOff("It will grow.", "It will grow.");
      await complete();
      expect(turns).toEqual(["claude", "codex"]);
    });
  });

  it.each([0, 0.3])(
    "uses Auto to join in, not to bid (minimum %s)",
    async (minConfidence) => {
      claude.capabilities.accessLevels.push({
        level: "auto",
        name: "Auto",
        description: "",
      });
      hub.updateParticipant(thread.id, thread.participant("claude"), {
        access: "auto",
      });
      says(codex, "One.");
      says(claude, "Two.");
      open({ minConfidence, maxTurns: 1 });
      await ask("@codex begin.");
      expect(turns).toEqual(["codex", "claude"]);
      expect(claude.started.map(({ access }) => access)).toEqual(
        minConfidence ? ["ask", "auto"] : ["auto"],
      );
      expect(claude.started.every(({ unasked }) => unasked)).toBe(true);
      expect(claude.prompts.at(-1)).toContain(
        "Only make changes within the user's request",
      );
      expect(claude.prompts.at(-1)).not.toContain("Do not change anything");
      if (minConfidence)
        expect(claude.prompts[0]).toContain("Do not use any tools");
    },
  );

  it("does not inherit ordinary editing permissions when joining in", async () => {
    says(codex, "Done.");
    open();
    await ask("@codex fix it.");
    expect(codex.started[0].access).toBe("edit");
    expect(codex.prompts[0]).not.toContain("[pass]");
    expect(claude.started[0].access).toBe("ask");
    expect(claude.prompts[0]).toContain("Nobody asked you");
    expect(claude.prompts[0]).toContain("[pass]");
    expect(claude.prompts[0]).toContain("@codex fix it.");
  });

  it("can be paused, resumed and switched off", async () => {
    says(codex, "One.");
    says(claude, "Two.", "Three.");
    open();
    hub.discuss(thread.id, { action: "pause" });
    await ask("@codex begin.");
    expect(turns).toEqual(["codex"]);
    hub.discuss(thread.id, { action: "resume" });
    await quiet();
    expect(turns).toEqual(["codex", "claude", "codex"]);
    hub.discuss(thread.id, { action: "stop" });
    await ask("@codex and now?");
    expect(turns).toHaveLength(4);
    expect(discussion()).toMatchObject({ endReason: "stopped" });
  });

  it("goes on without an agent that fails, until the human writes again", async () => {
    await hub.invite(thread.id, { ...ref("agy"), share: { mode: "all" } });
    says(codex, "One.", "Two.", "Three.");
    claude.script = () => {
      turns.push("claude");
      throw new Error("Out of credit");
    };
    says(agy, "I disagree.");
    open({ minConfidence: 0.3 });
    await ask("@codex begin.");
    // Claude is spared "I disagree." and "Two."
    expect(turns).toEqual(["codex", "claude", "agy", "codex"]);
    expect(discussion().status).toBe("active");
    await ask("@codex go on.");
    expect(turns.slice(4)).toEqual(["codex", "claude"]);
  });

  it("goes on without an agent that the human removes", async () => {
    await hub.invite(thread.id, { ...ref("agy"), share: { mode: "all" } });
    says(codex, "One.");
    claude.script = (tools) => (isBid(tools.prompt) ? "0.9" : works(tools));
    says(agy, "Two.");
    open();
    thread.post("@codex begin.");
    await thread.waitFor(() => expect(claude.started).toHaveLength(2));
    await hub.removeParticipant(thread.id, thread.participant("claude"));
    await rest();
    expect(discussion().status).toBe("active");
    expect(turns).toEqual(["codex", "agy", "codex"]);
  });

  it("offers everybody one turn, however much there is to read", async () => {
    for (let note = 1; note <= 5; note++)
      thread.post(`Note ${note} ${"x".repeat(90_000)}`, { to: [] });
    says(codex, "I see.");
    open();
    await rest();
    expect(turns).toEqual(["codex", "claude"]);
    // It has read them before its turn, but only here somebody can see that.
    const answer = thread.runs.find(({ replyId }) => replyId)!;
    expect(answer.notice).toContain("3 older messages did not fit");
  });

  it("does not repeat a question that an agent has passed on", async () => {
    says(codex, "@claude do you have anything to add?");
    open();
    await ask("@codex begin.");
    expect(turns).toEqual(["codex", "claude"]);
    hub.discuss(thread.id, { action: "stop" });
    open({ maxTurns: 20 });
    await rest();
    expect(turns).toHaveLength(2);
  });

  it("does not ask an agent forever that never confirms what it got", async () => {
    claude.startRun = (_request, listener) => {
      turns.push("claude");
      const result = { status: "completed", text: "" } as const;
      queueMicrotask(() => listener({ type: "finished", result }));
      return { cancel: async () => {}, respond: async () => {} };
    };
    says(codex, "One.");
    open();
    await ask("@codex begin.");
    expect(turns).toEqual(["codex", "claude"]);
  });

  it("gives way to a question of the human", async () => {
    says(codex, "One.");
    says(claude, "Sure.");
    open();
    hub.discuss(thread.id, { action: "pause" });
    await ask("@codex begin.");
    hub.discuss(thread.id, { action: "resume" });
    // Claude's turn is planned, but not sent yet.
    thread.post("@claude can you check it?");
    await thread.settled();
    await quiet();
    expect(thread.runs[1]).toMatchObject({ automatic: false });
    expect(thread.runs[1].optional).toBeUndefined();
    expect(claude.started[0]).toMatchObject({ access: "edit" });
    expect(claude.prompts[0]).not.toContain("Nobody asked you");
    expect(claude.started).toHaveLength(1);
  });

  it("offers an invited agent what the human shares with it", async () => {
    says(codex, "One.");
    open();
    await ask("@codex begin.");
    await hub.invite(thread.id, { ...ref("agy"), share: { mode: "none" } });
    await quiet();
    expect(agy.started).toEqual([]);
    hub.share(thread.id, thread.participant("agy"), [
      thread.message("One.").id,
    ]);
    await quiet();
    expect(agy.prompts).toEqual([expect.stringContaining("One.")]);
    expect(agy.prompts[0]).not.toContain("@codex begin.");
  });
});

describe("a restart of Porta", () => {
  const restart = async (toClaude: AgentAdapter = claude) => {
    hub.stop();
    ({ hub } = await lab.start({ local: [codex, toClaude, agy] }));
    thread = new ThreadUnderTest(hub, thread.id);
  };

  it("leaves an open discussion on when it rests", async () => {
    says(codex, "One.", "Two.");
    open();
    await ask("@codex begin.");
    await restart();
    expect(discussion().status).toBe("active");
    await ask("@codex go on.");
    expect(claude.started).toHaveLength(2);
  });

  it("keeps the mode on but holds the interrupted offer", async () => {
    says(codex, "One.");
    claude.script = () => new Promise(() => {});
    open();
    thread.post("@codex begin.");
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));
    await restart();
    expect(discussion()).toMatchObject({
      status: "active",
      restart: { offerId: expect.any(String) },
    });
  });

  describe("after the connection to an agent was lost", () => {
    let link: CuttableLink;

    /** Claude's answer is ready, but the others only know that it is lost. */
    beforeEach(async () => {
      link = new CuttableLink(claude);
      await restart(link);
      await hub.invite(thread.id, { ...ref("agy"), share: { mode: "all" } });
      const looked = gate();
      claude.script = async ({ prompt }) => {
        if (isBid(prompt)) return "0.9";
        await looked.opened;
        return "It will grow forever.";
      };
      says(codex, "Use a map.", "Good point.");
      open({ minConfidence: 0.3 });
      thread.post("@codex how do we cache this?");
      await thread.waitFor(() =>
        expect(thread.runs[3]?.nativeTurnId).toBeDefined(),
      );
      link.cut();
      await rest();
      looked.open();
      link.restore();
      expect(turns).toEqual(["codex"]);
      expect(discussion().status).toBe("active");
    });

    it("holds an answer that came in after the restart", async () => {
      await restart(link);
      await rest();
      expect(thread.transcript.at(-1)).toBe(
        "Claude Code: It will grow forever.",
      );
      expect(discussion()).toMatchObject({
        status: "active",
        restart: { offerId: expect.any(String) },
      });
      expect(turns).toEqual(["codex"]);
      says(claude);
      hub.discuss(thread.id, { action: "resumePrevious" });
      await rest();
      expect(thread.transcript.at(-1)).toBe("Codex: Good point.");
    });

    it("leaves one on that rests, when the agent has left", async () => {
      await hub.removeParticipant(thread.id, thread.participant("claude"));
      await restart(link);
      await rest();
      expect(discussion().status).toBe("active");
    });
  });

  it("holds work that would go on by itself", async () => {
    open();
    hub.discuss(thread.id, { action: "pause" });
    says(codex, "One.");
    await ask("@codex begin.");
    hub.discuss(thread.id, { action: "resume" });
    // Claude's turn is planned, but Porta stops before it has begun.
    await restart();
    await quiet();
    expect(claude.started).toEqual([]);
    expect(discussion()).toMatchObject({
      status: "active",
      restart: { offerId: expect.any(String) },
    });
    // It never heard of that turn, so it is still due.
    hub.discuss(thread.id, { action: "resumePrevious" });
    await rest();
    expect(claude.started).toHaveLength(1);
  });
});

describe("an agent that passes", () => {
  it.each([
    "[pass]",
    " [Pass]. ",
    "**[pass]**",
    "[pass]\n\nCodex is right.",
    "I have read it, and I agree.\n\n[pass]",
    "",
  ])("posts nothing when it says %j", async (text) => {
    says(codex, "One.");
    claude.script = () => text;
    open();
    await ask("@codex begin.");
    expect(thread.transcript).toEqual(["You: @codex begin.", "Codex: One."]);
    expect(thread.runs[1]).toMatchObject({
      status: "completed",
      optional: true,
    });
    expect(thread.runs[1].replyId).toBeUndefined();
    expect(discussion().turnsUsed).toBe(0);
  });

  it("is not taken for one when it says anything else", async () => {
    const report = "[PASS] login\n[FAIL] logout\n\nThe logout is broken.";
    says(codex, "One.");
    says(claude, report);
    open();
    await ask("@codex begin.");
    expect(thread.transcript[2]).toBe(`Claude Code: ${report}`);
  });

  it("only passes with the word alone when another agent asked it", async () => {
    says(codex, "@claude what do you think?", "@claude are you sure?");
    says(claude, "I agree.\n\n[pass]", "[pass]");
    open();
    await ask("@codex begin.");
    expect(thread.transcript.slice(2)).toEqual([
      "Claude Code: I agree.\n\n[pass]",
      "Codex: @claude are you sure?",
    ]);
  });

  it.each([
    [[], []],
    [
      ["Let me look.", ""],
      ["Let me look.", ""],
    ],
    // Until the word is complete, this could still become an answer.
    [["I agree.\n\n"], ["I agree.\n\n", "I agree.", ""]],
  ])(
    "does not show up while it writes that, after %j",
    async (before, seen) => {
      const done = gate();
      says(codex, "One.");
      claude.script = async ({ write }) => {
        const said = before.at(-1) ?? "";
        for (const text of [
          ...before,
          ...["[", "[pa", "[pass]"].map((word) => said + word),
        ]) {
          write(text);
          // A comment and the word can come so fast that nothing is in between.
          if (text) await new Promise((resolve) => setTimeout(resolve, 15));
        }
        await done.opened;
        return "[pass]";
      };
      open();
      const client = new TestClient(hub, thread.id).connect();
      thread.post("@codex begin.");
      await thread.waitFor(() => expect(claude.started).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(client.drafts.get(thread.runs[1].id) ?? "").toBe("");
      expect(thread.snapshot.drafts).toEqual([]);
      let shown = "";
      const all = client.frames.flatMap((frame) => {
        if (frame.type !== "draft") return [];
        shown = shown.slice(0, frame.offset) + frame.text;
        return [shown];
      });
      expect(all).toEqual(seen);
      done.open();
      await rest();
    },
  );

  it("is shown while it writes anything else", async () => {
    says(codex, "One.");
    claude.script = async ({ write }) => {
      write("[");
      write("[1] is wrong");
      await new Promise((resolve) => setTimeout(resolve, 15));
      return "[1] is wrong.";
    };
    open();
    const client = new TestClient(hub, thread.id).connect();
    await ask("@codex begin.");
    expect(client.drafts.get(thread.runs[1].id)).toBe("[1] is wrong");
  });

  it("does not hide what it did, only what it thought", async () => {
    says(codex, "One.", "Two.");
    claude.script = ({ activity }) => {
      activity("t1", { kind: "agent_message", text: "Let me look." });
      return "[pass]";
    };
    open();
    await ask("@codex begin.");
    expect(thread.runs[1].steps).toBeUndefined();
    expect(thread.transcript).toEqual(["You: @codex begin.", "Codex: One."]);
    expect(codex.started).toHaveLength(1);

    claude.script = ({ activity }) => {
      activity("t1", { kind: "agent_message", text: "Let me look." });
      activity("c1", { kind: "command", command: "ls", status: "done" });
      return "[pass]";
    };
    await ask("@codex go on.");
    const run = thread.runs.at(-1)!;
    expect(run).toMatchObject({ optional: true, steps: 2 });
    expect(hub.activity(thread.id, run.id)).toHaveLength(2);
  });

  it("stops a reply without leaking a partial pass or pausing everyone", async () => {
    says(codex, "One.");
    claude.script = (tools) => {
      tools.write("[pa");
      return works(tools);
    };
    open();
    thread.post("@codex begin.");
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));
    await thread.waitFor(() =>
      expect(thread.runs[1].nativeTurnId).toBeDefined(),
    );
    await hub.cancelRun(thread.id, thread.runs[1].id);
    await thread.settled();
    expect(thread.transcript).toHaveLength(2);
    expect(discussion().status).toBe("active");
    // Whoever is stopped should stay quiet until the human wants something.
    await rest();
    expect(claude.started).toHaveLength(1);
    says(claude, "Back.");
    await ask("@claude carry on.");
    expect(claude.started).toHaveLength(2);
  });

  it("does not say so when its session is opened as a thread", async () => {
    says(codex, "One.");
    open();
    await ask("@codex begin.");
    says(claude, "Sure.");
    await ask("@claude your view?");
    const { agent } = thread.snapshot.thread.participants[2];
    hub.delete(thread.id);
    const { thread: again } = await hub.create({
      agents: [{ ...ref("claude"), nativeSessionId: agent!.nativeSessionId }],
    });
    expect(new ThreadUnderTest(hub, again.id).transcript).toEqual([
      "You: @claude your view?",
      "Claude Code: Sure.",
    ]);
  });
});

it("a discussion for those who are asked works as before", async () => {
  says(codex, "@claude your turn.");
  says(claude, "Fine.");
  hub.discuss(thread.id, { action: "start", maxTurns: 5 });
  await ask("@codex begin.");
  // Nobody asked Codex, so it does not hear of the answer.
  expect(turns).toEqual(["codex", "claude"]);
  expect(claude.prompts[0]).not.toContain("[pass]");
  expect(discussion()).toMatchObject({ turnsUsed: 1, status: "active" });
});
