import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  ApprovalRequest,
  Message,
  Run,
  Thread,
} from "../../contract/index.js";
import type { ThreadHub, ThreadNews } from "../../hub/thread-hub.js";
import { HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import {
  askedNotice,
  finishedNotice,
  isStillNews,
  threadNotice,
} from "../notices.js";

const chat = {
  id: "c-1",
  title: "Tests",
  project: { name: "porta", path: "/work/porta" },
};

const request = (more: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: "r1",
  kind: "command",
  title: "Run this command?",
  subject: "pnpm test",
  options: [{ id: "yes", intent: "allow", label: "Allow" }],
  ...more,
});

const QUESTION: Partial<ApprovalRequest> = {
  kind: "question",
  title: "Input requested",
  subject: undefined,
  options: [],
  questions: [
    {
      id: "0",
      text: "Which store?",
      options: [],
      multiSelect: false,
      allowsText: true,
    },
  ],
};

describe("news from a shared thread", () => {
  const thread = {
    id: "th_1",
    title: "Cache",
    project: { name: "my project #1", path: "/work/my project #1" },
    participants: [
      { id: "human", name: "You" },
      { id: "p1", name: "Codex" },
    ],
  } as Thread;

  const asked = (more?: Partial<ApprovalRequest>) =>
    threadNotice({
      type: "asked",
      thread,
      approval: {
        id: "ap_1",
        runId: "r1",
        participantId: "p1",
        request: request(more),
        status: "pending",
        requestedAt: "2026-01-01T00:00:00.000Z",
      },
    });

  const finished = (run: Partial<Run>, text?: string) =>
    threadNotice({
      type: "finished",
      thread,
      run: { participantId: "p1", status: "completed", ...run },
      reply: text === undefined ? undefined : ({ text } as Message),
    } as ThreadNews);

  it("names the agent that asks, and leads to the thread", () => {
    expect(asked()).toEqual({
      title: "Codex needs your answer",
      body: "pnpm test",
      tag: expect.stringMatching(/^porta:th_1:[0-9a-f]{16}$/),
      path: "my%20project%20%231/th_1",
    });
  });

  it("shows the question, if there is one", () => {
    expect(asked(QUESTION).body).toBe("Which store?");
    expect(asked({ subject: undefined }).body).toBe("Run this command?");
  });

  it("shows the last answer in one line", () => {
    expect(finished({ replyId: "m1" }, "Use\n\na cache. ")).toEqual({
      title: "Codex · Cache",
      body: "Use a cache.",
      tag: "porta:th_1:finished",
      path: "my%20project%20%231/th_1",
    });
  });

  it("says what went wrong instead of half an answer", () => {
    const error = {
      code: "agent_error",
      message: "The limit is hit.",
    } as const;
    expect(finished({ status: "failed", error }, "I will").body).toBe(
      "The limit is hit.",
    );
    expect(finished({}).body).toBe("Codex finished without a message.");
    expect(finished({ status: "interrupted" }).body).toBe(
      "Codex did not finish.",
    );
  });

  it("leads to the thread also when it has no project", () => {
    const { path } = threadNotice({
      type: "finished",
      thread: { ...thread, project: undefined },
      run: { participantId: "p1", status: "completed" },
    } as ThreadNews);
    expect(path).toBe("unknown/th_1");
  });
});

describe("news from a thread that had to wait", () => {
  let lab: HubLab;
  let hub: ThreadHub;
  let thread: ThreadUnderTest;
  const codex = new ScriptedAdapter({ id: "codex", name: "Codex" });

  beforeEach(async () => {
    lab = new HubLab();
    ({ hub } = await lab.start({ local: [codex] }));
    const agents = [{ environmentId: "local", adapterId: "codex" }];
    thread = new ThreadUnderTest(hub, (await hub.create({ agents })).thread.id);
  });

  afterEach(() => lab.dispose());

  const areNews = () => lab.news.map((news) => isStillNews(news, hub));

  it("is out of date once somebody has answered", async () => {
    codex.script = async ({ ask }) => {
      await ask(request());
      return "Done.";
    };
    thread.post("Test it.");
    await thread.waitFor(() => expect(areNews()).toEqual([true]));
    const [{ id }] = thread.snapshot.approvals;
    await hub.respond(thread.id, id, { optionId: "yes" });
    await thread.settled();
    expect(areNews()).toEqual([false, true]);
  });

  it("is out of date once an agent is at work again", async () => {
    codex.script = () => "Done.";
    await thread.ask("Fix it.");
    expect(areNews()).toEqual([true]);
    codex.script = () => new Promise(() => {});
    thread.post("And this?");
    expect(areNews()).toEqual([false]);
  });

  it("is out of date once the thread is gone", async () => {
    codex.script = () => "Done.";
    await thread.ask("Fix it.");
    hub.delete(thread.id);
    expect(areNews()).toEqual([false]);
  });
});

describe("a one-to-one chat", () => {
  const asked = (more?: Partial<ApprovalRequest>) =>
    askedNotice(chat, "Antigravity", request(more));

  it("says the same as a thread", () => {
    expect(asked()).toEqual({
      title: "Antigravity needs your answer",
      body: "pnpm test",
      tag: expect.stringMatching(/^porta:c-1:[0-9a-f]{16}$/),
      path: "porta/c-1",
    });
    expect(
      finishedNotice(chat, "Antigravity", "Build completed.\n\nI updated it."),
    ).toEqual({
      title: "Antigravity · Tests",
      body: "Build completed. I updated it.",
      tag: "porta:c-1:finished",
      path: "porta/c-1",
    });
    expect(finishedNotice(chat, "Antigravity", " \n").body).toBe(
      "Antigravity finished without a message.",
    );
  });

  it("does not repeat the request in the tag, which only tells it apart", () => {
    const id = "x".repeat(4_000);
    const { tag } = asked({ id });
    expect(tag.length).toBeLessThan(40);
    expect(asked({ id }).tag).toBe(tag);
    expect(asked({ id: `${id}y` }).tag).not.toBe(tag);
  });

  it("shows files without the beginning of their address", () => {
    const file = { kind: "file_access", subject: "file:///app/src/App.tsx" };
    expect(asked(file as Partial<ApprovalRequest>).body).toBe(
      "/app/src/App.tsx",
    );
  });

  it("says where to answer when there is no button for it in Porta", () => {
    const title = "Antigravity needs an answer:";
    const where = "Answer this in the agent's own app.";
    expect(asked({ title, options: [] }).body).toBe(`pnpm test: ${where}`);
    expect(asked({ title, options: [], subject: "" }).body).toBe(
      `Antigravity needs an answer: ${where}`,
    );
    expect(asked({ ...QUESTION }).body).toBe("Which store?");
  });

  it("can do without a title and a project", () => {
    expect(finishedNotice({ id: "c-1" }, "Antigravity", "Done.")).toEqual({
      title: "Antigravity",
      body: "Done.",
      tag: "porta:c-1:finished",
      path: "unknown/c-1",
    });
  });
});

it("a long text is cut, because a notification shows only its beginning", () => {
  const text = "x".repeat(181);
  const cut = `${"x".repeat(179)}…`;
  expect(finishedNotice(chat, "Codex", text).body).toBe(cut);
  expect(finishedNotice(chat, "Codex", text.slice(1)).body).toBe(text.slice(1));
  expect(askedNotice(chat, "Codex", request({ subject: text })).body).toBe(cut);
  // Half an emoji would show up as a question mark.
  const emoji = `${"x".repeat(178)}😀 and more`;
  expect(finishedNotice(chat, "Codex", emoji).body).toBe(`${"x".repeat(178)}…`);
});
