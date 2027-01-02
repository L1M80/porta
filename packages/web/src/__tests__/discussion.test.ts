import { describe, expect, it } from "vitest";
import type {
  ActivityItem,
  Discussion,
  Message,
  Run,
  ThreadSnapshot,
} from "../contract";
import { agent, at, human, message, run, snapshot } from "../test/threads";
import {
  bidsOn,
  cameToNothing,
  goesOn,
  isReadingAlong,
  openQuestion,
} from "../transforms/discussion";
import { fromSnapshot } from "../transforms/threadState";

const open: Discussion = {
  id: "d1",
  open: true,
  status: "active",
  startedAt: at(0),
  maxTurns: 6,
  turnsUsed: 1,
  tokensUsed: 0,
  waiting: [],
};
const offer = run("r1", { automatic: true, optional: true });
/** The agent has said how much it wants to speak. */
const bid = (confidence: number, more: Partial<Run> = {}) =>
  run("b1", {
    automatic: true,
    optional: true,
    status: "completed",
    finishedAt: at(6),
    bid: { confidence },
    ...more,
  });
const stateOf = (more: Partial<ThreadSnapshot>) => fromSnapshot(snapshot(more));

describe("isReadingAlong", () => {
  const readsWith = (more: Partial<ThreadSnapshot>) => {
    const state = stateOf({ runs: [offer], ...more });
    return isReadingAlong(state, state.runs.r1);
  };
  const doing = (item: ActivityItem) =>
    readsWith({ activity: [{ id: "a1", runId: "r1", item }] });

  it("holds until the agent does something or begins to answer", () => {
    expect(readsWith({})).toBe(true);
    expect(doing({ kind: "agent_message", text: "Let me see." })).toBe(true);
    expect(doing({ kind: "command", command: "ls" })).toBe(false);
    expect(readsWith({ drafts: [{ runId: "r1", text: "No" }] })).toBe(false);
    expect(readsWith({ runs: [{ ...offer, status: "waiting" }] })).toBe(false);
  });

  it("does not hide why a discussion stands still", () => {
    const hint = "Codex answers there.";
    expect(readsWith({ runs: [{ ...offer, hint }] })).toBe(false);
  });

  it("does not hold for an agent that somebody asked", () => {
    expect(readsWith({ runs: [run("r1", { automatic: true })] })).toBe(false);
    // The human wants to know what becomes of a turn that they repeat.
    expect(readsWith({ runs: [run("r1", { optional: true })] })).toBe(false);
    const messages = [message("m1", 5, { toAnybody: true })];
    expect(readsWith({ messages })).toBe(false);
  });

  it("holds while an agent thinks about a number, but not in its turn", () => {
    const said = message("m1", 5, { authorId: "claude" });
    const reads = (question: Partial<Message>, ...runs: Run[]) =>
      readsWith({ messages: [{ ...said, ...question }], runs });
    const thinks = { ...offer, bid: {} };
    expect(reads({}, thinks)).toBe(true);
    expect(reads({ authorId: "human", toAnybody: true }, thinks)).toBe(true);
    const number = (confidence: number) =>
      bid(confidence, { messageIds: ["m1"] });
    expect(reads({}, number(0.8), offer)).toBe(false);
    // Nobody competes with an agent that is offered a turn after a low number.
    expect(reads({}, number(0.1), offer)).toBe(true);
    expect(reads({}, { ...number(0.8), messageIds: [] }, offer)).toBe(true);
  });
});

describe("cameToNothing", () => {
  const passed = { ...offer, status: "completed", finishedAt: at(6) } as const;

  it("holds only for a turn in which nothing happened", () => {
    expect(cameToNothing(passed, [])).toBe(true);
    // It says what the agent did not read. Nobody waits for that here.
    expect(cameToNothing({ ...passed, notice: "Something." }, [])).toBe(true);
    expect(cameToNothing({ ...passed, replyId: "m2" }, [])).toBe(false);
    expect(cameToNothing({ ...passed, steps: 2 }, [])).toBe(false);
    expect(cameToNothing({ ...passed, status: "failed" }, [])).toBe(false);
    expect(cameToNothing({ ...passed, optional: undefined }, [])).toBe(false);
    expect(cameToNothing({ ...passed, automatic: false }, [])).toBe(false);
  });

  it("holds for a turn that Porta could not offer any more", () => {
    const error = {
      code: "server_stopped",
      message: "Porta stopped.",
    } as const;
    const unsent = { ...passed, status: "interrupted", error } as const;
    expect(cameToNothing(unsent, [])).toBe(true);
    // The agent may have had this one, and somebody asked for the other.
    expect(cameToNothing({ ...unsent, startedAt: at(5) }, [])).toBe(false);
    expect(cameToNothing({ ...unsent, optional: undefined }, [])).toBe(false);
    const held = { ...passed, status: "canceled", shelved: true } as const;
    expect(cameToNothing(held, [])).toBe(true);
    expect(cameToNothing({ ...held, optional: undefined }, [])).toBe(true);
  });

  it("holds for a number, unless the agent did more or failed", () => {
    expect(cameToNothing(bid(0.8), [])).toBe(true);
    expect(cameToNothing(bid(0.8, { steps: 1 }), [])).toBe(false);
    const without = { bid: {}, status: "failed" } as const;
    expect(cameToNothing(bid(0, without), [])).toBe(false);
    // The human can stop many of them at once. With an answer, it is news.
    const stopped = { ...without, status: "canceled" } as const;
    expect(cameToNothing(bid(0, stopped), [])).toBe(true);
    expect(cameToNothing(bid(0, { ...stopped, steps: 1 }), [])).toBe(false);
    expect(cameToNothing({ ...passed, status: "canceled" }, [])).toBe(false);
  });

  it("keeps a turn in which the agent asked the human something", () => {
    const { approvals } = snapshot({
      approvals: [
        {
          id: "a1",
          runId: "r1",
          participantId: "codex",
          status: "denied",
          requestedAt: at(5),
          request: { id: "n1", kind: "command", title: "Run?", options: [] },
        },
      ],
    });
    expect(cameToNothing(passed, approvals)).toBe(false);
    expect(cameToNothing({ ...passed, id: "r2" }, approvals)).toBe(true);
  });
});

describe("bidsOn", () => {
  const people = new Map(
    ["codex", "claude", "agy"].map((id) => [id, agent(id)]),
  );
  const [codex, claude, agy] = ["codex", "claude", "agy"].map(
    (participantId) =>
      (confidence: number, triggerId = "m1") =>
        bid(confidence, { participantId, triggerId }),
  );
  const shown = (...runs: Run[]) => bidsOn("m1", runs, people);

  it("begins with the agent that wants to speak most", () => {
    expect(shown(codex(0.3), claude(1), agy(0.85))).toBe(
      "claude 1.0 · agy 0.85 · codex 0.3",
    );
    expect(shown(codex(0), claude(0))).toBe("codex 0.0 · claude 0.0");
  });

  it("leaves out who has not said a number about this message", () => {
    const failed = { ...claude(0), status: "failed", bid: {} } as const;
    expect(shown(codex(0.5), failed, agy(0.9, "m2"), offer)).toBe("codex 0.5");
    expect(shown(failed, offer)).toBe("");
  });

  it("only shows the last word of an agent", () => {
    expect(shown(codex(0.9), claude(0.5), codex(0.1))).toBe(
      "claude 0.5 · codex 0.1",
    );
  });

  it("does not round distinct scores into a tie or a small positive vote down to zero", () => {
    expect(shown(codex(0.951), claude(0.952), agy(0.001))).toBe(
      "claude 0.952 · codex 0.951 · agy 0.001",
    );
  });

  it("keeps valid ties in order and marks ignored and older stopped votes separately", () => {
    const late = {
      ...agy(0.95),
      roundId: "m1",
      bid: { confidence: 0.95, ignored: true as const },
    };
    const old = { ...agy(0.95), roundId: "m1", stopRequestedAt: at(4) };
    for (const last of [late, old]) {
      expect(shown(last, claude(0.95), codex(0.95))).toBe(
        "claude 0.95 · codex 0.95 · agy 0.95 (not counted)",
      );
    }
  });
});

describe("goesOn", () => {
  const asked = message("m1", 5, { to: ["claude"] });
  const said = message("m2", 6, { authorId: "claude", audience: ["codex"] });
  const answer = run("r0", {
    participantId: "claude",
    status: "completed",
    messageIds: ["m1"],
    replyId: "m2",
  });
  const after = (
    discussion: Partial<Discussion>,
    more: Partial<ThreadSnapshot> = {},
  ) =>
    goesOn(
      stateOf({
        thread: {
          ...snapshot().thread,
          discussion: { ...open, ...discussion },
        },
        messages: [asked, said],
        runs: [answer],
        ...more,
      }),
    );
  const read = run("r1", { status: "completed", messageIds: ["m1", "m2"] });

  it("continues the latest Volunteers ballot only in rotation and only on its own replies", () => {
    const question = { ...asked, to: ["codex", "claude"], volunteers: true };
    const first = message("first", 6, {
      authorId: "codex",
      audience: ["claude"],
    });
    const messages = [question, first, { ...said, seq: 7 }];
    const slot = {
      roundId: question.id,
      optional: true,
      status: "completed",
    } as const;
    const runs = [
      run("first", { ...slot, messageIds: ["m1"], replyId: first.id }),
      { ...answer, ...slot, messageIds: ["m1", first.id] },
    ];
    const rotation = { open: undefined, roundRobin: true };
    expect(after({}, { messages, runs })).toBe(false);
    expect(after(rotation, { messages, runs })).toBe(true);
    expect(after(rotation, { messages, runs: [...runs, read] })).toBe(false);
    const late = message("late", 8, {
      authorId: "claude",
      audience: ["codex"],
    });
    expect(after(rotation, { messages: [...messages, late], runs })).toBe(
      false,
    );
    const newer = { ...question, id: "next", seq: 8 };
    expect(after(rotation, { messages: [...messages, newer], runs })).toBe(
      false,
    );
  });

  it("holds while an agent has not read the newest message for it", () => {
    expect(after({})).toBe(true);
    expect(after({}, { runs: [answer, read] })).toBe(false);
    const before = { ...read, messageIds: ["m1"] };
    const runs = [answer, before];
    expect(after({}, { runs })).toBe(true);
    // Codex cannot see the message, or has it in its own session.
    const hidden = { ...said, audience: [] };
    expect(after({}, { messages: [asked, hidden], runs })).toBe(false);
    const own = { ...said, native: { participantId: "codex", turnId: "t" } };
    expect(after({}, { messages: [asked, own], runs })).toBe(false);
  });

  it("holds while an agent wants to speak and has not had its turn", () => {
    const wants = (confidence: number) =>
      bid(confidence, { messageIds: ["m1", "m2"], createdAt: at(7) });
    expect(after({}, { runs: [answer, wants(0.8)] })).toBe(true);
    expect(after({}, { runs: [answer, wants(0.1)] })).toBe(false);
    const turn = { ...read, triggerId: "m2", createdAt: at(8) };
    expect(after({}, { runs: [answer, wants(0.8), turn] })).toBe(false);

    // The numbers can use up the budget, but not the turn of the highest one.
    const spent = { tokenBudget: 8_000, tokensUsed: 9_000 };
    expect(after(spent, { runs: [answer, wants(0.8)] })).toBe(true);
    expect(after(spent, { runs: [answer, wants(0.8), turn] })).toBe(false);
  });

  it("holds again when an answer is completed that somebody has read", () => {
    const early = { ...read, startedSeq: 7 };
    expect(after({}, { runs: [answer, early] })).toBe(false);
    const messages = [asked, { ...said, changedSeq: 8 }];
    expect(after({}, { messages, runs: [answer, early] })).toBe(true);
    const late = { ...read, id: "r2", startedSeq: 9 };
    expect(after({}, { messages, runs: [answer, early, late] })).toBe(false);
    // Whoever is about to read it gets all of it.
    const next = run("r2", { messageIds: ["m2"] });
    expect(after({}, { messages, runs: [answer, early, next] })).toBe(false);
  });

  it("does not wait for an agent that failed since the human wrote", () => {
    const older = run("r1", { status: "completed", messageIds: ["m0"] });
    const failed = run("r2", {
      status: "failed",
      triggerId: "m1",
      messageIds: ["m1"],
      createdAt: at(2),
    });
    // The page with the older turn came in later.
    expect(after({}, { runs: [answer, failed, older] })).toBe(false);
    const question = message("m3", 7);
    const messages = [asked, said, question];
    expect(after({}, { messages, runs: [answer, failed] })).toBe(true);
  });

  it("does not count agents that have left", () => {
    const gone = agent("codex", { leftAt: at(6) });
    const thread = {
      ...snapshot().thread,
      participants: [human, gone, agent("claude")],
      discussion: open,
    };
    expect(after({}, { thread })).toBe(false);
  });

  it("ends when the human has to do something", () => {
    expect(after({ status: "paused" })).toBe(false);
    expect(after({ status: "ended" })).toBe(false);
    expect(after({ turnsUsed: 6 })).toBe(false);
    const spent = { tokenBudget: 8_000, tokensUsed: 9_000 };
    expect(after(spent)).toBe(false);
    const waiting = [{ participantId: "codex", messageId: "m2" }];
    expect(after({ ...spent, waiting })).toBe(false);
    expect(goesOn(stateOf({}))).toBe(false);
  });

  it("needs a question where agents only answer each other", () => {
    expect(after({ open: undefined })).toBe(false);
    const waiting = [{ participantId: "codex", messageId: "m2" }];
    expect(after({ open: undefined, waiting })).toBe(true);
  });
});

describe("openQuestion", () => {
  const spoken = message("m2", 6, { authorId: "codex", to: ["claude"] });
  const asked = (more: Partial<ThreadSnapshot>) =>
    openQuestion(stateOf({ messages: [message("m1", 5), spoken], ...more }));
  const heard = run("r1", { participantId: "claude", messageIds: ["m2"] });

  it("is what an agent has asked last, until the other one is done", () => {
    expect(asked({})).toEqual({ from: "codex", to: "claude" });
    const failed = { ...heard, status: "failed" } as const;
    expect(asked({ runs: [failed] })).toBeDefined();
    const passed = { ...heard, status: "completed" } as const;
    expect(asked({ runs: [passed] })).toBeUndefined();
    // It could only say how much it wants to speak.
    const onlyBid = { ...passed, bid: { confidence: 0.1 } };
    expect(asked({ runs: [onlyBid] })).toBeDefined();
  });

  it("is nothing that would not start a discussion", () => {
    const stopped = { ...spoken, status: "interrupted" } as const;
    expect(asked({ messages: [stopped] })).toBeUndefined();
    for (const id of ["codex", "claude"]) {
      const { thread } = snapshot();
      const participants = thread.participants.map((person) =>
        person.id === id ? { ...person, leftAt: at(8) } : person,
      );
      expect(asked({ thread: { ...thread, participants } })).toBeUndefined();
    }
  });

  it("is nothing that the human says, or that is for nobody", () => {
    expect(asked({ messages: [] })).toBeUndefined();
    const question = message("m3", 7, { to: ["claude"] });
    expect(asked({ messages: [spoken, question] })).toBeUndefined();
    expect(asked({ messages: [{ ...spoken, to: [] }] })).toBeUndefined();
  });
});
