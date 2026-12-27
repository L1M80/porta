import { describe, expect, it } from "vitest";
import type { ActivityItem, Discussion, ThreadSnapshot } from "../contract";
import { agent, at, human, message, run, snapshot } from "../test/threads";
import {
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
    expect(after({ tokenBudget: 8_000, tokensUsed: 9_000 })).toBe(false);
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
