import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Run, ThreadApproval, ThreadSnapshot } from "../contract";
import { useThreadNotifications } from "../hooks/useThreadNotifications";
import { agent, at, human, message, run, snapshot } from "../test/threads";
import { fromSnapshot } from "../transforms/threadState";
import { showBrowserNotification } from "../utils/browserNotifications";

vi.mock("../utils/browserNotifications", () => ({
  showBrowserNotification: vi.fn(),
}));

const notify = vi.mocked(showBrowserNotification);
const thread: ThreadSnapshot["thread"] = {
  ...snapshot().thread,
  participants: [
    human,
    agent("codex", { name: "Codex" }),
    agent("claude", { name: "Claude Code" }),
  ],
};

/** Shows a thread, then what becomes of it. */
function watch(first: Partial<ThreadSnapshot>, enabled = true) {
  const { rerender } = renderHook(
    (state: Partial<ThreadSnapshot>) =>
      useThreadNotifications(
        fromSnapshot(snapshot({ thread, ...state })),
        enabled,
      ),
    { initialProps: first },
  );
  return rerender;
}

const ended = (id: string, more: Partial<Run>): Run =>
  run(id, { status: "completed", finishedAt: at(5), ...more });

const asking = (id: string): ThreadApproval => ({
  id,
  runId: "r1",
  participantId: "codex",
  status: "pending",
  requestedAt: at(2),
  request: {
    id: `native-${id}`,
    kind: "command",
    title: "Run this command?",
    subject: "pnpm test",
    options: [],
  },
});

beforeEach(() => notify.mockClear());

describe("useThreadNotifications", () => {
  it("names the agent that asks, once for each request", () => {
    const change = watch({ runs: [run("r1")], approvals: [asking("a1")] });
    expect(notify).not.toHaveBeenCalled();

    const waiting = {
      runs: [run("r1", { status: "waiting" })],
      approvals: [asking("a1"), asking("a2")],
    };
    change(waiting);
    change({ ...waiting, seq: 12 });
    expect(notify.mock.calls).toEqual([
      [
        {
          title: "Codex needs your answer",
          body: "pnpm test",
          tag: "porta:th_1:a2",
        },
      ],
    ]);
  });

  it("shows an answer although Porta was to ask for it once more", () => {
    const answer = { authorId: "codex", text: "Published." };
    const change = watch({
      runs: [run("r1"), run("r2", { status: "queued", retryOf: "r1" })],
    });
    change({
      messages: [message("m1", 1), message("m2", 2, answer)],
      runs: [
        ended("r1", { replyId: "m2" }),
        ended("r2", {
          status: "canceled",
          finishedAt: at(6),
          retryOf: "r1",
          notice: "Codex has finished this after all.",
        }),
      ],
    });
    expect(notify.mock.calls).toMatchObject([[{ body: "Published." }]]);
  });

  it("shows the last answer when all agents have finished", () => {
    const answer = { authorId: "claude", text: "Use\na cache." };
    const change = watch({
      runs: [run("r1"), run("r2", { participantId: "claude" })],
    });
    change({ runs: [ended("r1", { replyId: "m2" }), run("r2")] });
    expect(notify).not.toHaveBeenCalled();

    change({
      messages: [message("m2", 11), message("m3", 13, answer)],
      runs: [
        ended("r1", { replyId: "m2" }),
        ended("r2", {
          participantId: "claude",
          replyId: "m3",
          finishedAt: at(6),
        }),
      ],
    });
    expect(notify.mock.calls).toEqual([
      [
        {
          title: "Cache: Claude Code",
          body: "Use a cache.",
          tag: "porta:th_1:finished",
        },
      ],
    ]);
  });

  it("says what went wrong instead of repeating an older answer", () => {
    const change = watch({ runs: [run("r1")] });
    change({
      messages: [message("m1", 5, { authorId: "codex", text: "Older" })],
      runs: [
        ended("r1", {
          status: "failed",
          error: { code: "agent_error", message: "The usage limit is hit." },
        }),
      ],
    });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Cache: Codex",
        body: "The usage limit is hit.",
      }),
    );
  });

  it("tells when an agent has finished after all", () => {
    const [codex, claude] = [
      ended("r1", { status: "failed" }),
      ended("r2", { participantId: "claude", finishedAt: at(6) }),
    ];
    const change = watch({ runs: [codex, claude] });
    // Its machine was away, and is back.
    change({ runs: [run("r1"), claude] });
    change({
      messages: [message("m2", 9, { authorId: "codex", text: "All green." })],
      runs: [ended("r1", { replyId: "m2", finishedAt: at(9) }), claude],
    });
    expect(notify.mock.calls).toMatchObject([
      [{ title: "Cache: Codex", body: "All green." }],
    ]);
  });

  it("is quiet about what the human stopped, and between automatic turns", () => {
    const change = watch({ runs: [run("r1")] });
    change({ runs: [ended("r1", { status: "canceled" })] });
    expect(notify).not.toHaveBeenCalled();

    change({ runs: [run("r2")] });
    change({
      thread: {
        ...thread,
        discussion: {
          id: "d1",
          status: "active",
          startedAt: at(1),
          maxTurns: 6,
          turnsUsed: 1,
          tokensUsed: 0,
          waiting: [{ participantId: "claude", messageId: "m2" }],
        },
      },
      runs: [ended("r2", { replyId: "m2" })],
    });
    expect(notify).not.toHaveBeenCalled();
  });

  describe("while agents may join in by themselves", () => {
    const open: ThreadSnapshot["thread"] = {
      ...thread,
      discussion: {
        id: "d1",
        open: true,
        status: "active",
        startedAt: at(1),
        maxTurns: 6,
        turnsUsed: 0,
        tokensUsed: 0,
        waiting: [],
      },
    };
    const question = message("m1", 1);
    const answer = message("m2", 6, {
      authorId: "codex",
      text: "Use a cache.",
      audience: ["claude"],
    });
    const answered = ended("r1", { messageIds: ["m1"], replyId: "m2" });
    const offer = (messageId: string, more: Partial<Run> = {}) =>
      run(`offer-${messageId}`, {
        participantId: "claude",
        automatic: true,
        optional: true,
        messageIds: ["m1", messageId],
        ...more,
      });
    const passed = { status: "completed", finishedAt: at(7) } as const;

    it("shows an answer once nobody has anything to add", () => {
      const change = watch({ thread: open, runs: [run("r1")] });
      const messages = [question, answer];
      change({ thread: open, messages, runs: [answered] });
      change({ thread: open, messages, runs: [answered, offer("m2")] });
      expect(notify).not.toHaveBeenCalled();
      change({ thread: open, messages, runs: [answered, offer("m2", passed)] });
      expect(notify.mock.calls).toEqual([
        [
          {
            title: "Cache: Codex",
            body: "Use a cache.",
            tag: "porta:th_1:finished",
          },
        ],
      ]);
    });

    it("shows the answer, and not that another agent could not join in", () => {
      const change = watch({ thread: open, runs: [run("r1")] });
      const failed = { ...passed, status: "failed" } as const;
      const runs = [answered, offer("m2", failed)];
      change({ thread: open, messages: [question, answer], runs });
      expect(notify.mock.lastCall![0].body).toBe("Use a cache.");
    });

    it("says so when no agent can answer a question for everybody", () => {
      const failed = (participantId: string, minute: number) =>
        offer("m3", {
          id: `offer-${participantId}`,
          participantId,
          triggerId: "m3",
          status: "failed",
          finishedAt: at(minute),
          error: { code: "agent_error", message: "The usage limit is hit." },
        });
      const runs = [failed("codex", 9), failed("claude", 10)];
      const messages = [question, answer, message("m3", 8)];
      const working = [answered, run("r3", { triggerId: "m3" })];
      const change = watch({ thread: open, messages, runs: working });
      change({ thread: open, messages, runs: [answered, ...runs] });
      expect(notify.mock.calls).toEqual([
        [
          {
            title: "Cache: Claude Code",
            body: "The usage limit is hit.",
            tag: "porta:th_1:finished",
          },
        ],
      ]);
    });

    it("does not go back to an older answer after such a question", () => {
      const note = (id: string, minute: number) =>
        message(id, minute, { audience: ["claude"] });
      const failed = offer("m3", {
        triggerId: "m3",
        status: "failed",
        finishedAt: at(9),
        error: { code: "agent_error", message: "There is no network." },
      });
      const messages = [question, answer, note("m3", 8)];
      const working = [answered, run("offer-m3", { triggerId: "m3" })];
      const change = watch({ thread: open, messages, runs: working });
      const runs = [answered, failed];
      change({ thread: open, messages, runs });
      expect(notify.mock.lastCall![0].body).toBe("There is no network.");

      notify.mockClear();
      const more = { thread: open, messages: [...messages, note("m4", 10)] };
      change({ ...more, runs: [...runs, offer("m4")] });
      change({ ...more, runs: [...runs, offer("m4", passed)] });
      expect(notify).not.toHaveBeenCalled();
    });

    it("is quiet when the human stopped the agent that joined in", () => {
      const change = watch({ thread: open, runs: [run("r1")] });
      const stopped = { ...passed, status: "canceled" } as const;
      const runs = [answered, offer("m2", stopped)];
      change({ thread: open, messages: [question, answer], runs });
      expect(notify).not.toHaveBeenCalled();
    });

    it("does not repeat an answer when a note leads to nothing", () => {
      const note = message("m3", 8, { audience: ["claude"] });
      const messages = [question, answer, note];
      const runs = [answered, offer("m2", passed)];
      const change = watch({ thread: open, messages, runs });
      change({ thread: open, messages, runs: [...runs, offer("m3")] });
      change({ thread: open, messages, runs: [...runs, offer("m3", passed)] });
      expect(notify).not.toHaveBeenCalled();
    });
  });

  it("is quiet when the human does not want it", () => {
    const change = watch({ runs: [run("r1")] }, false);
    change({ approvals: [asking("a1")], runs: [ended("r1", {})] });
    expect(notify).not.toHaveBeenCalled();
  });
});
