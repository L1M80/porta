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

  it("is quiet about what the human stopped", () => {
    const change = watch({ runs: [run("r1")] });
    change({ runs: [ended("r1", { status: "canceled" })] });
    expect(notify).not.toHaveBeenCalled();
  });

  it("is quiet when the human does not want it", () => {
    const change = watch({ runs: [run("r1")] }, false);
    change({ approvals: [asking("a1")], runs: [ended("r1", {})] });
    expect(notify).not.toHaveBeenCalled();
  });
});
