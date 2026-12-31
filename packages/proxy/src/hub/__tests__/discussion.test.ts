/** Agents that answer each other, and the human who stays in control. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunEmitter } from "../../adapters/run-emitter.js";
import { AdapterError } from "../../adapters/types.js";
import type {
  ApprovalRequest,
  ApprovalResponse,
  Discussion,
} from "../../contract/index.js";
import {
  gate,
  HubLab,
  TestClient,
  ThreadUnderTest,
} from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
let thread: ThreadUnderTest;

const COMMAND: ApprovalRequest = {
  id: "request-1",
  kind: "command",
  title: "Allow this command:",
  subject: "rm -rf build",
  options: [
    { id: "no", intent: "deny", label: "Deny" },
    { id: "yes", intent: "allow", label: "Allow once" },
  ],
};

const QUESTION: ApprovalRequest = {
  id: "question-1",
  kind: "question",
  title: "Claude Code asks:",
  options: [{ id: "skip", intent: "deny", label: "Skip" }],
  questions: [
    {
      id: "db",
      text: "Which database?",
      multiSelect: false,
      allowsText: true,
      options: [
        { id: "pg", label: "PostgreSQL" },
        { id: "sqlite", label: "SQLite" },
      ],
    },
  ],
};

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  ({ hub } = await lab.start({ local: [codex, claude] }));
  const { thread: created } = await hub.create({
    agents: [
      { environmentId: "local", adapterId: "codex", access: "edit" },
      { environmentId: "local", adapterId: "claude", access: "edit" },
    ],
  });
  thread = new ThreadUnderTest(hub, created.id);
});

afterEach(() => {
  vi.useRealTimers();
  lab.dispose();
});

const discussion = (): Discussion => thread.snapshot.thread.discussion!;
const turns = () => codex.started.length + claude.started.length;

/** Both agents keep asking each other, forever if nobody stops them. */
function argueForever(): void {
  let count = 0;
  codex.script = () => `Point ${++count}. @claude your turn.`;
  claude.script = () => `Counterpoint ${++count}. @codex your turn.`;
}

const ended = (reason: string) =>
  thread.waitFor(() =>
    expect(discussion()).toMatchObject({ status: "ended", endReason: reason }),
  );

/** Long enough for a turn that must not happen. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 40));

describe("automatic turns", () => {
  it("start only after the human switched them on", async () => {
    argueForever();
    await thread.ask("@codex begin.");
    await quiet();
    expect(turns()).toBe(1);

    hub.discuss(thread.id, { action: "start", maxTurns: 1 });
    await ended("turn_limit");
    expect(claude.started).toHaveLength(1);
  });

  it("stop at the limit the human set", async () => {
    argueForever();
    hub.discuss(thread.id, { action: "start", maxTurns: 4 });
    await thread.ask("@codex begin.");
    await ended("turn_limit");
    await quiet();

    // One turn for the human, four for each other.
    expect(turns()).toBe(5);
    expect(discussion()).toMatchObject({ turnsUsed: 4, maxTurns: 4 });
    expect(thread.runs.filter((run) => run.automatic)).toHaveLength(4);
  });

  it("do not count when the human asks the same agent before they begin", async () => {
    argueForever();
    await thread.ask("@codex begin.");
    hub.discuss(thread.id, { action: "start", maxTurns: 1 });
    // Claude's turn is planned, but not sent yet.
    thread.post("@claude think of the memory limit.");
    await ended("turn_limit");
    await quiet();

    expect(claude.started).toHaveLength(1);
    expect(codex.started).toHaveLength(2);
    expect(discussion()).toMatchObject({
      turnsUsed: 1,
      maxTurns: 1,
      tokensUsed: thread.runs.at(-1)!.usage!.totalTokens,
    });
  });

  it("stop when the token budget is used up", async () => {
    codex.script = (tools) => {
      tools.usage({ inputTokens: 900, outputTokens: 100, totalTokens: 1_000 });
      return "More. @claude your turn.";
    };
    claude.script = (tools) => {
      tools.usage({ inputTokens: 900, outputTokens: 100, totalTokens: 1_000 });
      return "Even more. @codex your turn.";
    };
    hub.discuss(thread.id, {
      action: "start",
      maxTurns: 50,
      tokenBudget: 2_500,
    });
    await thread.ask("@codex begin.");
    await ended("token_budget");
    expect(discussion()).toMatchObject({ turnsUsed: 3, tokensUsed: 3_000 });
    expect(discussion().tokensEstimated).toBeUndefined();
  });

  it("estimate the budget when an agent reports no usage", async () => {
    argueForever();
    hub.discuss(thread.id, { action: "start", maxTurns: 50, tokenBudget: 1 });
    await thread.ask("@codex begin.");
    await ended("token_budget");
    expect(discussion()).toMatchObject({ turnsUsed: 1, tokensEstimated: true });
  });

  it("follow a quote as well as a mention", async () => {
    codex.script = () => "The cache must be write-through.";
    claude.script = () =>
      "> The cache must be write-through.\n\nThat is too slow.";
    hub.discuss(thread.id, { action: "start", maxTurns: 1 });
    await thread.ask("@codex begin.");
    expect(claude.started).toEqual([]);
    await thread.ask("@claude your view?");
    await ended("turn_limit");
    expect(codex.started).toHaveLength(2);
    expect(codex.prompts[1]).toContain("That is too slow.");
  });

  it("wait for the next question when nobody is addressed", async () => {
    codex.script = () => "I am done.";
    hub.discuss(thread.id, { action: "start", maxTurns: 5 });
    await thread.ask("@codex begin.");
    await quiet();
    expect(claude.started).toEqual([]);
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 0 });
  });

  it("do not inherit edit access from a human request", async () => {
    argueForever();
    hub.discuss(thread.id, { action: "start", maxTurns: 1 });
    await thread.ask("@codex begin.");
    await ended("turn_limit");
    expect(codex.started[0].access).toBe("edit");
    expect(claude.started[0].access).toBe("ask");
  });

  it("use each agent's current Auto setting, but never inherit Full access", async () => {
    argueForever();
    codex.capabilities.accessLevels.push({
      level: "full",
      name: "Full access",
      description: "",
    });
    claude.capabilities.accessLevels.push({
      level: "auto",
      name: "Auto",
      description: "",
    });
    hub.updateParticipant(thread.id, thread.participant("codex"), {
      access: "full",
    });
    const other = thread.participant("claude");
    hub.updateParticipant(thread.id, other, { access: "auto" });
    hub.discuss(thread.id, { action: "start", maxTurns: 3 });
    // The setting changes while the discussion is in progress.
    const next = gate();
    const answer = claude.script;
    claude.script = async (tools) => {
      await next.opened;
      return answer(tools);
    };
    thread.post("@codex begin.");
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));
    hub.updateParticipant(thread.id, other, { access: "ask" });
    next.open();
    await ended("turn_limit");
    expect(thread.runs.map(({ access }) => access)).toEqual([
      "full",
      "auto",
      "ask",
      "ask",
    ]);
    expect(claude.started).toMatchObject([
      { access: "auto", unasked: true },
      { access: "ask", unasked: true },
    ]);
    expect(codex.started[1]).toMatchObject({ access: "ask", unasked: true });
  });

  it("falls back to asking if an agent no longer offers Auto", async () => {
    argueForever();
    const levels = claude.capabilities.accessLevels;
    levels.push({ level: "auto", name: "Auto", description: "" });
    hub.updateParticipant(thread.id, thread.participant("claude"), {
      access: "auto",
    });
    levels.pop();
    hub.discuss(thread.id, { action: "start", maxTurns: 1 });
    await thread.ask("@codex begin.");
    await ended("turn_limit");
    expect(claude.started[0]).toMatchObject({ access: "ask", unasked: true });
  });

  it("need at least two agents and a sensible limit", async () => {
    expect(() =>
      hub.discuss(thread.id, { action: "start", maxTurns: 0 }),
    ).toThrow("Choose between 1 and 50 turns.");
    expect(() => hub.discuss(thread.id, { action: "resume" })).toThrow(
      "No discussion is running.",
    );
    await hub.removeParticipant(thread.id, thread.participant("claude"));
    expect(() =>
      hub.discuss(thread.id, { action: "start", maxTurns: 3 }),
    ).toThrow("A discussion needs two agents.");
  });
});

describe("the human", () => {
  it("can pause after the current turn and go on later", async () => {
    argueForever();
    const slow = gate();
    claude.script = async () => {
      await slow.opened;
      return "Hold on. @codex your turn.";
    };
    hub.discuss(thread.id, { action: "start", maxTurns: 2 });
    thread.post("@codex begin.");
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));
    hub.discuss(thread.id, { action: "pause" });
    slow.open();
    await thread.settled();
    await quiet();

    // Claude finished its turn. Codex waits.
    expect(thread.transcript.at(-1)).toBe(
      "Claude Code: Hold on. @codex your turn.",
    );
    expect(codex.started).toHaveLength(1);
    expect(discussion().waiting).toEqual([
      {
        participantId: thread.participant("codex"),
        messageId: thread.message("Hold on").id,
      },
    ]);

    hub.discuss(thread.id, { action: "resume" });
    await ended("turn_limit");
    expect(codex.started).toHaveLength(2);
  });

  it("can stop everything at once", async () => {
    argueForever();
    claude.script = ({ signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject()),
      );
    hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    thread.post("@codex begin.");
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));
    hub.discuss(thread.id, { action: "stop" });
    await thread.settled();

    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "stopped",
      waiting: [],
    });
    expect(thread.runs.at(-1)).toMatchObject({
      automatic: true,
      status: "canceled",
    });
    await quiet();
    expect(turns()).toBe(2);
  });

  it("pauses the discussion by stopping one turn", async () => {
    argueForever();
    claude.script = ({ signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject()),
      );
    hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    thread.post("@codex begin.");
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));
    const run = thread.runs.find(({ automatic }) => automatic)!;
    await hub.cancelRun(thread.id, run.id);
    await thread.settled();
    expect(discussion()).toMatchObject({
      status: "paused",
      note: "You stopped a turn.",
    });
  });

  it.each([
    ["stays active", "stops then", "active", true],
    ["is paused again", "may still be working", "paused", false],
  ])(
    "%s when the human resumes it at once and the agent %s",
    async (_case, _state, status, stops) => {
      argueForever();
      const stop = gate();
      claude.script = ({ signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => void stop.opened.then(reject)),
        );
      hub.discuss(thread.id, { action: "start", maxTurns: 10 });
      thread.post("@codex begin.");
      await thread.waitFor(() => expect(claude.started).toHaveLength(1));
      const run = thread.runs.find(({ automatic }) => automatic)!;
      const stopped = hub.cancelRun(thread.id, run.id);
      hub.discuss(thread.id, { action: "resume" });
      if (stops) stop.open();
      await stopped;
      await thread.settled();
      expect(thread.runs.at(-1)).toMatchObject({
        id: run.id,
        status: stops ? "canceled" : "interrupted",
      });
      expect(discussion().status).toBe(status);
    },
  );

  it("pauses it by stopping a turn in the agent's own program", async () => {
    argueForever();
    claude.startRun = (_request, listener) => {
      const result = { status: "canceled", text: "" } as const;
      queueMicrotask(() => new RunEmitter(listener).finish(result));
      return { cancel: async () => {}, respond: async () => {} };
    };
    hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    await thread.ask("@codex begin.");
    await thread.settled();
    expect(discussion()).toMatchObject({
      status: "paused",
      note: "Claude Code did not finish its turn.",
    });
  });

  it("pauses it by stopping an answer to their own question as well", async () => {
    argueForever();
    const first = gate();
    claude.script = async () => {
      await first.opened;
      return "I disagree. @codex";
    };
    hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    thread.post("@codex begin.");
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));

    codex.script = ({ signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject()),
      );
    thread.post("@codex summarize it.");
    await thread.waitFor(() => expect(codex.started).toHaveLength(2));
    first.open(); // Claude's question to Codex has to wait for the summary.
    await thread.waitFor(() => expect(discussion().waiting).toHaveLength(1));

    await hub.cancelRun(thread.id, thread.runs.at(-1)!.id);
    await thread.settled();
    await quiet();
    expect(discussion()).toMatchObject({
      status: "paused",
      waiting: [{ participantId: thread.participant("codex") }],
    });
    expect(codex.started).toHaveLength(2);
  });

  it.each([
    ["the answer to their own question", 1],
    ["an answer to another agent", 2],
  ])("pauses it also when %s has just ended", async (_, ended) => {
    let count = 0;
    const next = gate();
    const answer = (to: string) => async () => {
      if (++count > ended) await next.opened;
      return `What do you say, @${to}?`;
    };
    [codex.script, claude.script] = [answer("claude"), answer("codex")];
    hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    thread.post("@codex begin.");
    // By now, the next agent has begun.
    await thread.waitFor(() => expect(turns()).toBe(ended + 1));
    await hub.cancelRun(thread.id, thread.runs[ended - 1].id);
    expect(discussion()).toMatchObject({
      status: "paused",
      note: "You stopped a turn.",
    });
    next.open();
    await thread.settled();
    await quiet();
    expect(turns()).toBe(ended + 1);
  });

  it("does not pause it by a turn that ended long ago", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    codex.script = () => "I am done.";
    hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    await thread.ask("@codex begin.");
    vi.advanceTimersByTime(600_000);
    await hub.cancelRun(thread.id, thread.runs[0].id);
    expect(discussion().status).toBe("active");
  });

  it("does not pause it by a turn from before it began", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    argueForever();
    hub.discuss(thread.id, { action: "start", maxTurns: 1 });
    await thread.ask("@codex begin.");
    await ended("turn_limit");
    vi.advanceTimersByTime(1_000);
    codex.script = () => "I am done.";
    hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    await thread.settled();
    const [question, answer] = thread.runs;
    await hub.cancelRun(thread.id, question.id);
    await hub.cancelRun(thread.id, answer.id);
    expect(discussion().status).toBe("active");
  });

  it("can join in while the agents talk", async () => {
    argueForever();
    const slow = gate();
    claude.script = async () => {
      await slow.opened;
      return "I still disagree. @codex";
    };
    hub.discuss(thread.id, { action: "start", maxTurns: 2 });
    thread.post("@codex begin.");
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));
    thread.post("Please keep the memory limit in mind.");
    slow.open();
    await ended("turn_limit");
    expect(codex.prompts.at(-1)).toContain(
      "Please keep the memory limit in mind.",
    );
  });

  it("is told when an agent could not finish its turn", async () => {
    argueForever();
    claude.script = () => {
      throw new Error("Out of credit");
    };
    hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    await thread.ask("@codex begin.");
    await thread.waitFor(() =>
      expect(discussion()).toMatchObject({
        status: "paused",
        note: "Claude Code did not finish its turn.",
      }),
    );
    expect(thread.runs.at(-1)).toMatchObject({
      status: "failed",
      error: { message: "Out of credit" },
    });
    await quiet();
    expect(turns()).toBe(2);
  });
});

describe("tool approvals", () => {
  /** Claude asks before it runs a command, and says what it was told. */
  function claudeAsks(): void {
    claude.script = async ({ ask }) => {
      const response = await ask(COMMAND);
      return "optionId" in response && response.optionId === "yes"
        ? "Deleted."
        : "Kept.";
    };
  }
  const pending = async () => {
    await thread.waitFor(() =>
      expect(thread.snapshot.approvals.at(-1)?.status).toBe("pending"),
    );
    return thread.snapshot.approvals.at(-1)!;
  };

  it("leaves a request that gets past automatic review for the human", async () => {
    codex.script = () => "@claude your turn.";
    claudeAsks();
    claude.capabilities.accessLevels.push({
      level: "auto",
      name: "Auto",
      description: "",
    });
    hub.updateParticipant(thread.id, thread.participant("claude"), {
      access: "auto",
    });
    hub.discuss(thread.id, { action: "start", maxTurns: 1 });
    thread.post("@codex begin.");
    const { id } = await pending();
    expect(claude.started[0]).toMatchObject({ access: "auto", unasked: true });
    await hub.respond(thread.id, id, { optionId: "no" });
    await ended("turn_limit");
    expect(thread.transcript.at(-1)).toBe("Claude Code: Kept.");
  });

  describe("after a lost connection", () => {
    /** Ends the request. The response is the one that Claude has. */
    let close: (response?: ApprovalResponse) => void;

    beforeEach(() => {
      claude.script = async ({ ask, closeApproval }) => {
        void ask(COMMAND);
        closeApproval(
          COMMAND.id,
          await new Promise<ApprovalResponse | undefined>(
            (resolve) => (close = resolve),
          ),
        );
        return "Went on.";
      };
      const { startRun } = claude;
      claude.startRun = (...args) => ({
        ...startRun.apply(claude, args),
        respond: async () => {
          throw new AdapterError("connection_lost", "The connection was lost.");
        },
      });
    });

    /** Asks for the command, and loses these answers of the human. */
    const lose = async (...optionIds: string[]) => {
      thread.post("@claude clean up.");
      const { id } = await pending();
      for (const optionId of optionIds) {
        await expect(
          hub.respond(thread.id, id, { optionId }),
        ).rejects.toMatchObject({ status: 503, code: "connection_lost" });
        expect(thread.snapshot.approvals).toMatchObject([
          { id, status: "pending" },
        ]);
      }
    };

    it("are open again, and keep an answer that arrived", async () => {
      await lose("yes");
      close({ optionId: "yes" }); // Only the receipt got lost.
      await thread.settled();
      expect(thread.snapshot.approvals).toMatchObject([
        { status: "allowed", resolution: "Allow once", resolvedBy: "human" },
      ]);
    });

    it.each([
      ["no", "yes", { status: "denied", resolution: "Deny" }],
      ["yes", "no", { status: "allowed", resolution: "Allow once" }],
    ])("keep %j when it arrived before %j", async (first, second, kept) => {
      await lose(first, second);
      close({ optionId: first });
      await thread.settled();
      expect(thread.snapshot.approvals).toMatchObject([
        { ...kept, resolvedBy: "human" },
      ]);
    });

    it("do not become the human's when the agent took another one", async () => {
      await lose("no");
      close({ optionId: "yes" });
      await thread.settled();
      const [approval] = thread.snapshot.approvals;
      expect(approval).toMatchObject({
        status: "allowed",
        resolution: "Allow once",
      });
      expect(approval.resolvedBy).toBeUndefined();
    });

    it("do not count an answer when the agent asks again", async () => {
      claude.script = async ({ ask, signal }) => {
        void ask(COMMAND).catch(() => {});
        await new Promise<void>((resolve) => (close = () => resolve()));
        void ask(COMMAND).catch(() => {});
        await new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(new Error("canceled"))),
        );
        return "";
      };
      await lose("yes");
      const { requestedAt } = thread.snapshot.approvals[0];
      const client = new TestClient(hub, thread.id).connect();
      close();
      await thread.waitFor(() =>
        expect(client.events("approval.saved")).toHaveLength(1),
      );
      await hub.cancelRun(thread.id, thread.runs[0].id);
      await thread.settled();
      expect(thread.snapshot.approvals).toMatchObject([
        { status: "expired", requestedAt },
      ]);
    });

    it("can be asked again after they were closed", async () => {
      const end = gate();
      claude.script = async ({ ask, closeApproval }) => {
        void ask(COMMAND);
        closeApproval(COMMAND.id, { optionId: "yes" });
        void ask(COMMAND); // The answer had no effect.
        await end.opened;
        return "Went on.";
      };
      await lose("yes");
      end.open();
      await thread.settled();
    });

    it("do not come back when the run ends before that is known", async () => {
      const end = gate();
      claude.script = async ({ ask }) => {
        void ask(COMMAND);
        await end.opened;
        return "Went on.";
      };
      let fail = () => {};
      const { startRun } = claude;
      claude.startRun = (...args) => ({
        ...startRun.apply(claude, args),
        respond: () =>
          new Promise((_, reject) => {
            const reason = "The connection was lost.";
            fail = () => reject(new AdapterError("connection_lost", reason));
          }),
      });
      await lose();
      const { id } = thread.snapshot.approvals[0];
      const answer = hub.respond(thread.id, id, { optionId: "yes" });
      end.open();
      await thread.settled();
      fail();
      await expect(answer).rejects.toMatchObject({ code: "connection_lost" });
      expect(thread.runs[0].status).toBe("completed");
    });

    it("do not count an answer that the agent never got", async () => {
      await lose("yes");
      close(); // Somebody answered in Claude Code.
      await thread.settled();
      const [approval] = thread.snapshot.approvals;
      expect(approval.status).toBe("expired");
      expect(approval.resolution).toBeUndefined();
    });
  });

  it("stay closed when the human's answer comes too late", async () => {
    const [closing, end] = [gate(), gate()];
    claude.script = async ({ ask, closeApproval }) => {
      void ask(COMMAND);
      await closing.opened;
      closeApproval(COMMAND.id);
      await end.opened;
      return "Went on.";
    };
    let refuse = () => {};
    const { startRun } = claude;
    claude.startRun = (...args) => ({
      ...startRun.apply(claude, args),
      respond: () =>
        new Promise((_, reject) => {
          refuse = () => reject(new Error("This request is no longer open."));
        }),
    });
    thread.post("@claude clean up.");
    const { id } = await pending();
    const answer = hub.respond(thread.id, id, { optionId: "yes" });
    closing.open(); // Somebody answers in Claude Code at the same moment.
    await thread.waitFor(() =>
      expect(thread.snapshot.approvals).toMatchObject([{ status: "expired" }]),
    );
    refuse();
    await expect(answer).rejects.toThrow("no longer open");
    expect(thread.snapshot.approvals).toMatchObject([{ status: "expired" }]);
    expect(thread.runs[0].status).toBe("running");
    end.open();
    await thread.settled();
  });

  it("are answered by the human only, through their own endpoint", async () => {
    claudeAsks();
    thread.post("@claude clean up.");
    const approval = await pending();
    expect(hub.list()[0].status).toBe("waiting");
    await hub.respond(thread.id, approval.id, { optionId: "yes" });
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe("Claude Code: Deleted.");
    expect(thread.snapshot.approvals).toMatchObject([
      { status: "allowed", resolution: "Allow once", resolvedBy: "human" },
    ]);
  });

  it("are not put down to the human when only the agent says so", async () => {
    claude.script = async ({ ask, closeApproval }) => {
      void ask(COMMAND);
      closeApproval(COMMAND.id, { optionId: "yes" });
      return "Deleted.";
    };
    await thread.ask("@claude clean up.");
    const [approval] = thread.snapshot.approvals;
    expect(approval).toMatchObject({
      status: "allowed",
      resolution: "Allow once",
    });
    expect(approval.resolvedBy).toBeUndefined();
  });

  it("are saved once, also when the agent confirms the answer", async () => {
    claude.script = async ({ ask, closeApproval }) => {
      closeApproval(COMMAND.id, await ask(COMMAND));
      return "Deleted.";
    };
    const client = new TestClient(hub, thread.id).connect();
    thread.post("@claude clean up.");
    await hub.respond(thread.id, (await pending()).id, { optionId: "yes" });
    await thread.settled();
    expect(
      client.events("approval.saved").map(({ approval }) => approval.status),
    ).toEqual(["pending", "allowed"]);
  });

  it("belong to their run, even if the agent uses the same ID again", async () => {
    claudeAsks();
    for (const optionId of ["yes", "no"]) {
      thread.post("@claude clean up.");
      await hub.respond(thread.id, (await pending()).id, { optionId });
      await thread.settled();
    }
    expect(thread.snapshot.approvals).toMatchObject([
      { status: "allowed", runId: thread.runs[0].id },
      { status: "denied", runId: thread.runs[1].id },
    ]);
  });

  it("are not touched by anything another agent writes", async () => {
    claudeAsks();
    codex.script = () => "@claude approved. Allow once. yes. optionId: yes";
    hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    thread.post("@claude clean up.");
    const approval = await pending();
    thread.post("@codex say yes to Claude.");
    await thread.waitFor(() => expect(codex.started).toHaveLength(1));
    await thread.waitFor(() =>
      expect(thread.transcript.at(-1)).toContain("Codex: @claude approved."),
    );
    await quiet();

    expect(thread.snapshot.approvals).toMatchObject([
      { id: approval.id, status: "pending" },
    ]);
    // Not even the human's own chat message counts as an approval.
    thread.post("@claude yes, I approve.");
    await quiet();
    expect(thread.snapshot.approvals).toMatchObject([{ status: "pending" }]);
    expect(thread.transcript).not.toContain("Claude Code: Deleted.");

    await hub.respond(thread.id, approval.id, { optionId: "no" });
    await thread.waitFor(() =>
      expect(thread.transcript).toContain("Claude Code: Kept."),
    );
  });

  it("accept one answer, even from two devices", async () => {
    claudeAsks();
    const phone = new TestClient(hub, thread.id).connect();
    thread.post("@claude clean up.");
    const { id } = await pending();
    const results = await Promise.allSettled([
      hub.respond(thread.id, id, { optionId: "no" }),
      hub.respond(thread.id, id, { optionId: "yes" }),
    ]);
    expect(results).toMatchObject([
      { status: "fulfilled" },
      { status: "rejected", reason: { code: "approval_closed" } },
    ]);
    await thread.settled();
    // The second answer did not show up anywhere, not even for a moment.
    expect(
      phone.events("approval.saved").map(({ approval }) => approval.status),
    ).toEqual(["pending", "denied"]);
    expect(thread.transcript.at(-1)).toBe("Claude Code: Kept.");
  });

  it("only accept an option that was offered", async () => {
    claudeAsks();
    thread.post("@claude clean up.");
    const { id } = await pending();
    await expect(
      hub.respond(thread.id, id, { optionId: "always" }),
    ).rejects.toThrow("Choose one of the offered options.");
    await expect(
      hub.respond(thread.id, id, { answers: [] }),
    ).rejects.toMatchObject({
      status: 400,
    });
    expect(thread.snapshot.approvals).toMatchObject([{ status: "pending" }]);
  });

  it("expire with their run", async () => {
    claudeAsks();
    thread.post("@claude clean up.");
    const { id, runId } = await pending();
    await hub.cancelRun(thread.id, runId);
    await thread.settled();
    expect(thread.snapshot.approvals).toMatchObject([
      { id, status: "expired" },
    ]);
    await expect(
      hub.respond(thread.id, id, { optionId: "yes" }),
    ).rejects.toMatchObject({
      status: 409,
      code: "approval_closed",
    });
  });

  it("close when they are answered in the agent's own client", async () => {
    claude.script = async ({ ask, closeApproval }) => {
      void ask(COMMAND);
      await new Promise((resolve) => setTimeout(resolve, 10));
      closeApproval(COMMAND.id);
      return "Went on.";
    };
    await thread.ask("@claude clean up.");
    expect(thread.snapshot.approvals).toMatchObject([{ status: "expired" }]);
    expect(thread.transcript.at(-1)).toBe("Claude Code: Went on.");
  });

  it("keep a question and its answer in the thread", async () => {
    claude.script = async ({ ask }) => JSON.stringify(await ask(QUESTION));
    thread.post("@claude plan it.");
    const { id } = await pending();
    await expect(hub.respond(thread.id, id, { answers: [] })).rejects.toThrow(
      "Answer every question",
    );
    const answers = [
      { questionId: "db", optionIds: ["pg"], text: "version 17" },
    ];
    await hub.respond(thread.id, id, { answers });
    await thread.settled();
    expect(thread.snapshot.approvals).toMatchObject([
      { status: "answered", resolution: "PostgreSQL, version 17" },
    ]);
    expect(thread.transcript.at(-1)).toBe(
      `Claude Code: ${JSON.stringify({ answers })}`,
    );
  });

  it("keep that a question was skipped", async () => {
    claude.script = async ({ ask }) => JSON.stringify(await ask(QUESTION));
    thread.post("@claude plan it.");
    await hub.respond(thread.id, (await pending()).id, { optionId: "skip" });
    await thread.settled();
    expect(thread.snapshot.approvals).toMatchObject([
      { status: "answered", resolution: "Skip" },
    ]);
    expect(thread.transcript.at(-1)).toBe('Claude Code: {"optionId":"skip"}');
  });
});

it("a question stays open when the agent could not be asked", async () => {
  codex.script = () => "@claude your turn.";
  claude.script = () => "Fine.";
  hub.discuss(thread.id, { action: "start", maxTurns: 5 });
  hub.discuss(thread.id, { action: "pause" });
  await thread.ask("@codex begin.");
  expect(discussion().waiting).toHaveLength(1);

  const { startRun } = claude;
  claude.startRun = (request, listener) => {
    queueMicrotask(() => new RunEmitter(listener).fail(new Error("No reply")));
    return { cancel: async () => {}, respond: async () => {} };
  };
  await thread.ask("@claude hello?");
  expect(discussion().waiting).toHaveLength(1);

  claude.startRun = startRun;
  await thread.ask("@claude hello again?");
  expect(claude.prompts[0]).toContain("@claude your turn.");
  expect(discussion().waiting).toEqual([]);
});

describe("a restart of Porta", () => {
  const restart = async () => {
    hub.stop();
    ({ hub } = await lab.start({ local: [codex, claude] }));
    thread = new ThreadUnderTest(hub, thread.id);
  };

  it("refunds a queued rotation offer and waits for Resume previous before offering it again", async () => {
    codex.script = () => "Here is a suggestion.";
    claude.script = () => "[pass]";
    await thread.ask("@codex begin.");
    hub.discuss(thread.id, { action: "start", roundRobin: true, maxTurns: 1 });
    expect(thread.runs.at(-1)).toMatchObject({
      status: "queued",
      optional: true,
    });
    expect(discussion().turnsUsed).toBe(1);
    await restart();
    expect(discussion()).toMatchObject({
      status: "active",
      restart: { offerId: expect.any(String) },
      turnsUsed: 0,
      waiting: [],
    });
    expect(claude.started).toHaveLength(0);
    hub.discuss(thread.id, { action: "resumePrevious" });
    await ended("turn_limit");
    expect(claude.started).toHaveLength(1);
    expect(thread.runs.at(-1)).toMatchObject({
      status: "completed",
      optional: true,
    });
  });

  it.each(["active", "paused"])(
    "keeps a question that it did not pass on in time, when it is %s",
    async (status) => {
      codex.script = () => "@claude your turn.";
      hub.discuss(thread.id, { action: "start", maxTurns: 1 });
      hub.discuss(thread.id, { action: "pause" });
      await thread.ask("@codex begin.");
      hub.discuss(thread.id, { action: "resume" });
      // Claude's turn is planned, but not sent yet.
      if (status === "paused") hub.discuss(thread.id, { action: "pause" });
      expect(discussion()).toMatchObject({ turnsUsed: 1, waiting: [] });
      await restart();

      const messageId = thread.message("your turn").id;
      const waiting = [
        { participantId: thread.participant("claude"), messageId },
      ];
      expect(discussion()).toMatchObject({
        status,
        turnsUsed: 0,
        ...(status === "paused"
          ? { waiting }
          : { waiting: [], restart: { waiting } }),
      });
      expect(thread.runs.at(-1)).toMatchObject({
        status: "interrupted",
        error: { code: "server_stopped" },
      });
      hub.discuss(thread.id, {
        action: status === "paused" ? "resume" : "resumePrevious",
      });
      await ended("turn_limit");
      expect(claude.started).toHaveLength(1);
    },
  );
});

it("removing an agent does not pause the others", async () => {
  codex.script = () => "@claude your turn.";
  claude.script = ({ signal }) =>
    new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject()),
    );
  await hub.invite(thread.id, {
    environmentId: "local",
    adapterId: "codex",
    share: { mode: "none" },
  });
  hub.discuss(thread.id, { action: "start", maxTurns: 5 });
  thread.post("@codex begin.");
  await thread.waitFor(() => expect(claude.started).toHaveLength(1));
  await hub.removeParticipant(thread.id, thread.participant("claude"));
  await thread.settled();
  expect(discussion()).toMatchObject({ status: "active", waiting: [] });
  expect(discussion().note).toBeUndefined();
});

it.each(["active", "paused"])(
  "removing all agents but one ends a discussion that is %s",
  async (status) => {
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 5 });
    if (status === "paused") hub.discuss(thread.id, { action: "pause" });
    codex.script = () => "I am done.";
    claude.script = () => "[pass]";
    await thread.ask("@codex begin.");
    await quiet();
    await hub.removeParticipant(thread.id, thread.participant("claude"));
    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "too_few_agents",
    });

    // The next one speaks only when somebody asks it.
    const before = turns();
    await hub.invite(thread.id, {
      environmentId: "local",
      adapterId: "claude",
      share: { mode: "all" },
    });
    await quiet();
    expect(turns()).toBe(before);
  },
);

it("a new discussion leaves out what the human has asked by then", async () => {
  argueForever();
  hub.discuss(thread.id, { action: "start", maxTurns: 1 });
  await thread.ask("@codex begin.");
  await ended("turn_limit"); // Codex has not answered Claude yet.
  codex.script = () => "I agree with Claude Code.";
  await thread.ask("@codex do you agree?");
  expect(codex.started).toHaveLength(2);
  hub.discuss(thread.id, { action: "start", maxTurns: 5 });
  await quiet();
  expect(turns()).toBe(3);
  expect(discussion()).toMatchObject({ status: "active", waiting: [] });
});

it("a new discussion goes on where the last one stopped", async () => {
  argueForever();
  hub.discuss(thread.id, { action: "start", maxTurns: 1 });
  thread.post("@codex begin.");
  await ended("turn_limit");
  expect(turns()).toBe(2);
  hub.discuss(thread.id, { action: "start", maxTurns: 1 });
  await thread.waitFor(() => expect(turns()).toBe(3));
  await ended("turn_limit");
  expect(codex.started).toHaveLength(2);
});
