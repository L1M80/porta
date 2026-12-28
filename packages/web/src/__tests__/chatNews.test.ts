import { describe, expect, it } from "vitest";
import type {
  ApprovalRequest,
  ThreadSnapshot,
  TranscriptItem,
} from "../contract";
import { agent, at, human, message, run, snapshot } from "../test/threads";
import { newsOfChat, newsOfThread } from "../transforms/chatNews";
import { fromSnapshot } from "../transforms/threadState";

const request = (id: string, subject: string): ApprovalRequest => ({
  id,
  kind: "command",
  title: "Run this command?",
  subject,
  options: [
    { id: "deny", label: "Reject", intent: "deny" },
    { id: "allow", label: "Approve", intent: "allow" },
  ],
});
const says = (text: string): TranscriptItem => ({
  kind: "agent_message",
  text,
});

describe("the news of a chat", () => {
  it("are the requests that nobody has answered yet", () => {
    const command = { kind: "command", command: "ls" } as const;
    const file: ApprovalRequest = {
      ...request("r3", "file:///app/src/App.tsx"),
      kind: "file_access",
    };
    const { requests } = newsOfChat(
      [
        { ...command, status: "done", approval: request("r1", "ls") },
        { ...command, status: "waiting", approval: request("r2", "rm -r a") },
        { kind: "approval", status: "waiting", request: file },
        { ...command, status: "waiting" },
        { kind: "tool", category: "web", summary: "", status: "waiting" },
      ],
      "Build",
    );
    expect(requests).toEqual([
      { id: "r2", words: { title: "Porta needs approval", body: "rm -r a" } },
      {
        id: "r3",
        words: { title: "Porta needs file access", body: "/app/src/App.tsx" },
      },
    ]);
  });

  it.each<[string, TranscriptItem[], string]>([
    [
      "what the agent has said last",
      [says("First."), says("Done."), says("  "), { kind: "command", command: "ls" }],
      "Done.",
    ],
    [
      "what went wrong after that",
      [says("I look."), { kind: "error", message: "The quota is used up." }],
      "The quota is used up.",
    ],
    [
      "what went wrong with an answer",
      [{ kind: "agent_message", text: "I", error: "The answer broke off." }],
      "The answer broke off.",
    ],
    [
      "that it is over, if there is nothing else",
      [{ kind: "user_message", text: "Build it" }],
      "Build is now idle.",
    ],
  ])("end with %s", (_, items, body) => {
    expect(newsOfChat(items, "Build").finished).toEqual({
      title: "Porta job finished",
      body,
    });
  });
});

describe("the news of a thread", () => {
  const news = (more: Partial<ThreadSnapshot>) =>
    newsOfThread(fromSnapshot(snapshot(more)));
  const ended = (minute: number) => ({
    status: "completed" as const,
    startedAt: at(minute),
    finishedAt: at(minute),
  });
  const question = message("m1", 1);
  const replies = [
    question,
    message("m2", 2, { authorId: "codex", text: "Use the cache." }),
    message("m3", 3, { authorId: "claude", text: "I agree." }),
  ];

  it("name the agent that asks", () => {
    const { requests } = news({
      approvals: [
        {
          id: "a1",
          runId: "r1",
          participantId: "claude",
          status: "pending",
          request: request("x", "npm test"),
          requestedAt: at(1),
        },
        {
          id: "a2",
          runId: "r1",
          participantId: "claude",
          status: "allowed",
          request: request("y", "ls"),
          requestedAt: at(1),
        },
      ],
    });
    expect(requests).toEqual([
      { id: "a1", words: { title: "claude needs approval", body: "npm test" } },
    ]);
  });

  it("are the words of the agent that was done last", () => {
    const runs = [
      run("r2", { participantId: "claude", replyId: "m3", ...ended(3) }),
      run("r1", { replyId: "m2", ...ended(2) }),
    ];
    expect(news({ messages: replies, runs })).toMatchObject({
      finished: { title: "claude job finished", body: "I agree." },
      finishedId: "r2",
    });
  });

  it("say what went wrong", () => {
    const message = "Codex is not logged in.";
    const error = { code: "agent_unavailable", message } as const;
    const runs = [run("r1", { ...ended(2), status: "failed", error })];
    expect(news({ runs }).finished).toEqual({
      title: "codex job finished",
      body: "Codex is not logged in.",
    });
  });

  it("leave out what the human has done themselves, or need not know", () => {
    const passed = run("r2", { automatic: true, optional: true, ...ended(4) });
    const stopped = run("r3", { ...ended(5), status: "canceled" });
    const answered = run("r1", { replyId: "m2", ...ended(2) });
    expect(news({ messages: replies, runs: [answered, passed] })).toMatchObject(
      { finishedId: "r1" },
    );
    expect(news({ messages: replies, runs: [answered, stopped] })).toEqual({
      requests: [],
    });
    expect(news({ runs: [] })).toEqual({ requests: [] });
  });

  it("still know the name of an agent that has left", () => {
    const { thread } = snapshot();
    const gone = agent("codex", { leftAt: at(9) });
    const runs = [run("r1", { replyId: "m2", ...ended(2) })];
    expect(
      news({
        thread: { ...thread, participants: [human, gone] },
        messages: replies,
        runs,
      }).finished?.title,
    ).toBe("codex job finished");
  });
});
