import { describe, expect, it } from "vitest";
import type { ThreadEventBody, ThreadFrame, ThreadSnapshot } from "../contract";
import { agent, at, message, run, snapshot } from "../test/threads";
import {
  addOlderPage,
  applyFrame,
  fromSnapshot,
  refresh,
  type ThreadState,
} from "../transforms/threadState";
import { liveRuns, toTimeline } from "../transforms/threadTimeline";

const event = (seq: number, body: ThreadEventBody): ThreadFrame => ({
  type: "event",
  event: { ...body, seq, at: at(30) },
});

function play(state: ThreadState, ...frames: ThreadFrame[]): ThreadState {
  return frames.reduce((current, frame) => {
    const next = applyFrame(current, frame);
    if (!next) throw new Error("A frame was missing.");
    return next;
  }, state);
}

describe("applyFrame", () => {
  it("adds and replaces messages in the shared order", () => {
    const state = play(
      fromSnapshot(snapshot()),
      event(11, { type: "message.saved", message: message("m2", 11) }),
      event(12, {
        type: "message.saved",
        message: message("m1", 5, { text: "changed" }),
      }),
    );
    expect(state.messages.map(({ text }) => text)).toEqual(["changed", "m2"]);
    expect(state.seq).toBe(12);
  });

  it("ignores what it has seen and notices what it has missed", () => {
    const state = fromSnapshot(snapshot());
    const seen = event(10, {
      type: "message.saved",
      message: message("m2", 10),
    });
    const later = event(12, {
      type: "message.saved",
      message: message("m3", 12),
    });
    expect(applyFrame(state, seen)).toBe(state);
    expect(applyFrame(state, later)).toBeUndefined();
  });

  it("does not put a changed old message at the end", () => {
    const state = play(
      fromSnapshot(snapshot({ hasMoreMessages: true })),
      event(11, { type: "message.saved", message: message("m0", 2) }),
    );
    expect(state.messages.map(({ id }) => id)).toEqual(["m1"]);
  });

  it("builds a draft and drops it when the run ends", () => {
    const writing = play(
      fromSnapshot(snapshot({ runs: [run("r1")] })),
      { type: "draft", runId: "r1", offset: 0, text: "Hello wrold" },
      { type: "draft", runId: "r1", offset: 7, text: "orld" },
    );
    expect(writing.drafts).toEqual({ r1: "Hello world" });
    const done = play(
      writing,
      event(11, { type: "run.saved", run: run("r1", { status: "completed" }) }),
    );
    expect(done.drafts).toEqual({});
  });

  it("keeps the latest version of each activity", () => {
    const activity = (id: string, summary: string): ThreadFrame => ({
      type: "activity",
      activity: {
        id,
        runId: "r1",
        item: { kind: "tool", category: "read", summary },
      },
    });
    const state = play(
      fromSnapshot(snapshot()),
      activity("a", "Reading"),
      activity("b", "Searching"),
      activity("a", "Read 3 files"),
    );
    expect(state.activity.r1.map(({ item }) => item)).toMatchObject([
      { summary: "Read 3 files" },
      { summary: "Searching" },
    ]);
  });

  it("notes who can see a message after it was shared", () => {
    const state = play(
      fromSnapshot(
        snapshot({ messages: [message("m1", 5, { audience: ["codex"] })] }),
      ),
      event(11, {
        type: "messages.shared",
        participantId: "claude",
        messageIds: ["m1"],
      }),
    );
    expect(state.messages[0].audience).toEqual(["codex", "claude"]);
  });

  it("updates participants, the title and the discussion", () => {
    const state = play(
      fromSnapshot(snapshot()),
      event(11, {
        type: "thread.saved",
        thread: { id: "th_1", title: "New title", createdAt: at(0) },
      }),
      event(12, {
        type: "participant.saved",
        participant: { ...agent("claude"), leftAt: at(12) },
      }),
      event(13, {
        type: "discussion.saved",
        discussion: {
          id: "d1",
          status: "active",
          startedAt: at(13),
          maxTurns: 6,
          turnsUsed: 0,
          tokensUsed: 0,
          waiting: [],
        },
      }),
    );
    expect(state.thread).toMatchObject({
      title: "New title",
      discussion: { status: "active" },
    });
    expect(state.thread.participants).toHaveLength(3);
    expect(state.thread.participants[2].leftAt).toBe(at(12));
  });
});

it("addOlderPage keeps newer knowledge and adds each message once", () => {
  const state = fromSnapshot(
    snapshot({
      hasMoreMessages: true,
      runs: [run("r1", { status: "completed" })],
    }),
  );
  const older = addOlderPage(state, {
    messages: [message("m0", 2), message("m1", 5, { text: "stale" })],
    hasMoreMessages: false,
    runs: [run("r1"), run("r0")],
    approvals: [],
  });
  expect(older.messages.map(({ text }) => text)).toEqual(["m0", "m1"]);
  expect(older.runs.r1.status).toBe("completed");
  expect(Object.keys(older.runs).sort()).toEqual(["r0", "r1"]);
  expect(older.hasMoreMessages).toBe(false);
});

describe("refresh", () => {
  const known = addOlderPage(
    fromSnapshot(snapshot({ hasMoreMessages: true, runs: [run("r2")] })),
    {
      messages: [message("m0", 2)],
      hasMoreMessages: false,
      runs: [run("r0", { status: "completed" })],
      approvals: [],
    },
  );

  it("keeps the older messages that were already here", () => {
    const state = refresh(
      known,
      snapshot({
        messages: [message("m1", 5, { text: "changed" }), message("m2", 12)],
        hasMoreMessages: true,
      }),
    );
    expect(state.messages.map(({ text }) => text)).toEqual([
      "m0",
      "changed",
      "m2",
    ]);
    expect(state.hasMoreMessages).toBe(false);
    // The snapshot would name r2 if it was still going on.
    expect(Object.keys(state.runs)).toEqual(["r0"]);
  });

  it("starts again when messages are missing in between", () => {
    const next = snapshot({
      messages: [message("m90", 90)],
      hasMoreMessages: true,
    });
    expect(refresh(known, next)).toEqual(fromSnapshot(next));
    expect(refresh(null, next)).toEqual(fromSnapshot(next));
  });
});

describe("toTimeline", () => {
  const timelineOf = (more: Partial<ThreadSnapshot>) => {
    const { messages, runs, thread } = fromSnapshot(snapshot(more));
    return toTimeline(messages, Object.values(runs), thread.participants);
  };
  const order = (more: Partial<ThreadSnapshot>) =>
    timelineOf(more).map((entry) =>
      entry.kind === "message" ? entry.message.id : entry.run.id,
    );

  it("shows a turn without an answer where it ended", () => {
    expect(
      order({
        messages: [message("m1", 1), message("m5", 5), message("m9", 9)],
        runs: [
          run("failed", { status: "failed", finishedAt: at(6) }),
          run("answered", {
            status: "completed",
            finishedAt: at(5),
            replyId: "m5",
          }),
          run("working"),
        ],
      }),
    ).toEqual(["m1", "m5", "failed", "m9"]);
  });

  it("does not let imported history pull a turn to the wrong place", () => {
    expect(
      order({
        messages: [
          message("m1", 1),
          message("imported", 2, {
            createdAt: at(0),
            native: { participantId: "codex", turnId: "t" },
          }),
          message("m9", 9),
        ],
        runs: [run("failed", { status: "failed", finishedAt: at(6) })],
      }),
    ).toEqual(["m1", "failed", "imported", "m9"]);
  });

  it("names the agents that have not seen a message", () => {
    const [entry] = timelineOf({
      messages: [
        message("m1", 1, {
          audience: [],
          native: { participantId: "codex", turnId: "t" },
        }),
      ],
    });
    expect(entry).toMatchObject({ hiddenFrom: [{ id: "claude" }] });
  });
});

describe("liveRuns", () => {
  it("lists the agents at work in the order they were asked", () => {
    const { runs } = fromSnapshot(
      snapshot({
        runs: [
          run("second", { status: "waiting", createdAt: at(4) }),
          run("ended", { status: "canceled", finishedAt: at(3) }),
          run("first", { status: "queued", createdAt: at(2) }),
        ],
      }),
    );
    expect(liveRuns(runs).map(({ id }) => id)).toEqual(["first", "second"]);
  });
});
