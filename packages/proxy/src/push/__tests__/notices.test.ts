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

  const asked = () =>
    threadNotice({
      type: "asked",
      thread,
      approval: {
        id: "ap_1",
        runId: "r1",
        participantId: "p1",
        request: request(),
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
      title: "Codex needs approval",
      body: "pnpm test",
      tag: expect.stringMatching(/^porta:th_1:[0-9a-f]{16}$/),
      path: "my%20project%20%231/th_1",
    });
  });

  it("shows the last answer", () => {
    expect(finished({ replyId: "m1" }, "Use a cache.")).toEqual({
      title: "Codex job finished",
      body: "Use a cache.",
      tag: "porta:th_1:run-finished",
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
    askedNotice(chat, request(more));

  it("speaks as Porta, and leads to the chat", () => {
    expect(asked()).toEqual({
      title: "Porta needs approval",
      body: "pnpm test",
      tag: expect.stringMatching(/^porta:c-1:[0-9a-f]{16}$/),
      path: "porta/c-1",
    });
    expect(finishedNotice(chat, "All tests pass.")).toEqual({
      title: "Porta job finished",
      body: "All tests pass.",
      tag: "porta:c-1:run-finished",
      path: "porta/c-1",
    });
    expect(finishedNotice(chat, "").body).toBe("Tests is now idle.");
  });

  it("does not repeat the request in the tag, which only tells it apart", () => {
    const id = "x".repeat(4_000);
    const { tag } = asked({ id });
    expect(tag.length).toBeLessThan(40);
    expect(asked({ id }).tag).toBe(tag);
    expect(asked({ id: `${id}y` }).tag).not.toBe(tag);
  });

  it("can do without a title and a project", () => {
    expect(finishedNotice({ id: "c-1" })).toEqual({
      title: "Porta job finished",
      body: "The current session is now idle.",
      tag: "porta:c-1:run-finished",
      path: "unknown/c-1",
    });
  });
});
