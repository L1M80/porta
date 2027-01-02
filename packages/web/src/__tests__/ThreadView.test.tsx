import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentsApi, threadsApi } from "../api/threads";
import { ThreadView } from "../components/thread/ThreadView";
import type {
  PostMessageResponse,
  Run,
  RunActivity,
  ThreadSnapshot,
} from "../contract";
import { useImagePicker } from "../hooks/useImagePicker";
import { useThread } from "../hooks/useThread";
import { image, pick, previews, uploaded } from "../test/images";
import { choose, list, offered } from "../test/select";
import {
  agent,
  approval,
  at,
  environment,
  human,
  message,
  MODELS,
  run,
  snapshot,
} from "../test/threads";
import { fromSnapshot } from "../transforms/threadState";

vi.mock("../hooks/useThread", () => ({ useThread: vi.fn() }));
vi.mock("../api/threads");

const post = vi.mocked(threadsApi.post);
/** Porta has stored the message, and the thread is up to date. */
const stored: PostMessageResponse = { message: message("m9", 10) };

const directory = {
  threads: [],
  environments: [environment()],
  sessions: [],
  missing: [],
  workspaces: [{ uri: "file:///work/porta", name: "porta" }],
  refresh: () => {},
};

const ANSWERED = [
  message("m1", 5, { text: "Speed it up", to: ["codex"], audience: ["codex"] }),
  message("m2", 6, { authorId: "codex", text: "Use a cache", audience: [] }),
];

const participants = (...ids: string[]): ThreadSnapshot["thread"] => ({
  ...snapshot().thread,
  participants: [human, ...ids.map((id) => agent(id))],
});

/** An agent that somebody has invited since. */
const reviewer = agent("reviewer", { joinedAt: at(9) });

const question: ThreadSnapshot["approvals"][number] = {
  id: "a1",
  runId: "r1",
  participantId: "codex",
  status: "pending",
  requestedAt: at(7),
  request: {
    id: "native-1",
    kind: "question",
    title: "Input requested",
    options: [{ id: "skip", intent: "deny", label: "Skip" }],
    questions: [
      {
        id: "0",
        text: "Which store?",
        options: [],
        multiSelect: false,
        allowsText: true,
      },
    ],
  },
};

/** Agents may join in by themselves, and Claude has just been offered a turn. */
const joining: ThreadSnapshot["thread"] = {
  ...snapshot().thread,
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
/** Codex answered the human, and Claude may read it. */
const ANSWER: Partial<ThreadSnapshot> = {
  thread: joining,
  messages: [ANSWERED[0], { ...ANSWERED[1], audience: ["claude"] }],
};
const answered = run("r1", {
  status: "completed",
  finishedAt: at(6),
  messageIds: ["m1"],
  replyId: "m2",
});
const offer = run("r2", {
  participantId: "claude",
  automatic: true,
  optional: true,
  triggerId: "m2",
  messageIds: ["m2"],
  createdAt: at(7),
});

/** Shows a thread. The returned function changes what the server says. */
function openThread(
  first: Partial<ThreadSnapshot> = {},
  environments = directory.environments,
) {
  const state = (
    more: Partial<ThreadSnapshot>,
    problem: string | null = null,
  ) => {
    vi.mocked(useThread).mockReturnValue({
      state: fromSnapshot(snapshot({ messages: ANSWERED, ...more })),
      problem,
      ended: false,
      loadOlder: vi.fn().mockResolvedValue(0),
    });
  };
  const Page = () => (
    <ThreadView
      threadId="th_1"
      directory={{ ...directory, environments }}
      browserNotificationsEnabled={false}
      picker={useImagePicker("th_1")}
      onMenuToggle={() => {}}
      onChanged={() => {}}
    />
  );
  state(first);
  const { rerender } = render(<Page />, { wrapper: MemoryRouter });
  return (more: Partial<ThreadSnapshot>, problem?: string) => {
    state(more, problem);
    rerender(<Page />);
  };
}

const composer = () => screen.getByRole("textbox", { name: "Message" });
const write = (text: string) => userEvent.type(composer(), text);
const discussion = () => screen.getByRole("region", { name: "Discussion" });
const click = (name: string | RegExp) =>
  userEvent.click(screen.getByRole("button", { name }));
/** Who answers the next message, as the page says it. */
const receiver = () =>
  list("Who answers")
    .querySelector(".model-selector-label")
    ?.textContent?.trim();
const ask = (name: string) => choose("Who answers", name);

const buttonIn = (messageId: string, name: string) =>
  within(document.getElementById(messageId)!).queryByRole("button", { name });
const replyTo = (messageId: string) =>
  userEvent.click(buttonIn(messageId, "Reply")!);

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(agentsApi.models).mockResolvedValue(MODELS);
  post.mockResolvedValue(stored);
});

describe("follow-ups", () => {
  const active = run("r1", {
    canSteer: true,
    nativeTurnId: "turn",
    messageIds: ["m1"],
  });
  const start = { messages: [ANSWERED[0]], runs: [active] };

  it("pins a live correction to the visible turn, including in Open mode", async () => {
    openThread({ ...start, thread: joining });
    expect(receiver()).toBe("codex");
    expect(list("Follow-up delivery")).toHaveTextContent("Add to current work");
    await write("Include tests");
    await click("Send");
    expect(post.mock.lastCall![1]).toMatchObject({
      to: ["codex"],
      followUp: { mode: "steer", runIds: ["r1"] },
    });
  });

  it.each([true, false])(
    "retains Whoever and updates a lone worker without addressing it (explicit selection: %s)",
    async (explicit) => {
      const change = openThread({
        thread: joining,
        runs: explicit ? [active] : [],
      });
      if (explicit) {
        expect(receiver()).toBe("codex");
        await ask("Whoever wants to");
      }
      await write("Any ideas?");
      await click("Send");
      change({ thread: joining, runs: [active] });
      expect(receiver()).toBe("Whoever wants to");
      await write("And this?");
      await click("Send");
      expect(post.mock.calls.map(([, request]) => request.to)).toEqual([
        [],
        [],
      ]);
      const live = { mode: "steer", runIds: ["r1"] };
      expect(post.mock.calls.map(([, request]) => request.followUp)).toEqual([
        explicit ? live : undefined,
        live,
      ]);
      await ask("codex");
      expect(list("Follow-up delivery")).toHaveTextContent(
        "Add to current work",
      );
      await write("Do it");
      await click("Send");
      expect(post.mock.lastCall![1]).toMatchObject({
        to: ["codex"],
        followUp: { mode: "steer", runIds: ["r1"] },
      });
      expect(receiver()).toBe("codex");
    },
  );

  it("keeps Whoever non-destructive and can leave a remark for later", async () => {
    const other = run("r2", { participantId: "claude", automatic: true });
    openThread({ ...start, thread: joining, runs: [active, other] });
    await choose("Follow-up delivery", "Stop and continue");
    await ask("Whoever wants to");
    expect(screen.getByText("codex: live · claude: next turn")).toBeVisible();
    await userEvent.click(list("Follow-up delivery"));
    expect(offered()).not.toContain("Stop and continue");
    await userEvent.click(
      screen.getByRole("option", { name: "Next turn only" }),
    );
    await write("For later");
    await click("Send");
    expect(post.mock.lastCall![1].to).toEqual([]);
    expect(post.mock.lastCall![1].followUp).toBeUndefined();
  });

  it("distinguishes a declined open update from a queued assignment", () => {
    openThread({
      thread: joining,
      messages: [
        ANSWERED[0],
        message("m2", 7, { to: [], toAnybody: true, liveFor: ["r1", "r2"] }),
      ],
      runs: [
        {
          ...active,
          steers: [{ messageId: "m2", promptId: "p", status: "accepted" }],
        },
        run("r2", {
          participantId: "claude",
          automatic: true,
          canSteer: false,
        }),
      ],
    });
    expect(screen.getByText(/codex: update accepted/)).toHaveTextContent(
      "claude: not received live",
    );
  });

  it("distinguishes pickup from a receipt for the same input per agent", () => {
    const receipt = {
      messageId: "m2",
      promptId: "p",
      status: "accepted",
    } as const;
    openThread({
      thread: joining,
      messages: [ANSWERED[0], message("m2", 7, { to: ["codex", "claude"] })],
      runs: [
        { ...active, steers: [receipt] },
        run("r2", {
          participantId: "claude",
          steers: [{ ...receipt, promptId: "p2", started: true }],
        }),
      ],
    });
    expect(screen.getByText(/codex: update accepted/)).toHaveTextContent(
      "claude: picked up during work",
    );
  });

  it("lets the human queue instead and does not leapfrog a waiting question", async () => {
    const change = openThread(start);
    await choose("Follow-up delivery", "Queue for next turn");
    await write("Later");
    await click("Send");
    expect(post.mock.lastCall![1].followUp).toBeUndefined();
    change({ ...start, runs: [active, run("r2", { status: "queued" })] });
    expect(list("Follow-up delivery")).toHaveTextContent("Queue for next turn");
    await userEvent.click(list("Follow-up delivery"));
    expect(offered()).not.toContain("Add to current work");
  });

  it("steers only capable recipients of Everyone, and shows an uncertain receipt", async () => {
    const other = run("r2", { participantId: "claude" });
    const change = openThread({ ...start, runs: [active, other] });
    await ask("Everyone");
    expect(screen.getByText("codex: live · claude: next turn")).toBeVisible();
    await write("Include tests");
    await click("Send");
    expect(post.mock.lastCall![1]).toMatchObject({
      to: ["codex", "claude"],
      followUp: { mode: "steer", runIds: ["r1"] },
    });
    change({
      messages: [ANSWERED[0], message("m2", 7, { to: ["codex", "claude"] })],
      runs: [
        {
          ...active,
          steers: [{ messageId: "m2", promptId: "p", status: "unknown" }],
        },
        run("r3", {
          participantId: "claude",
          status: "queued",
          messageIds: ["m2"],
        }),
      ],
    });
    expect(screen.getByText(/codex: delivery uncertain/)).toHaveTextContent(
      "claude: queued",
    );
  });

  it("requires an explicit choice to interrupt and never stops a replacement turn", async () => {
    const change = openThread({ ...start, runs: [run("r1")] });
    expect(list("Follow-up delivery")).toHaveTextContent("Queue for next turn");
    await choose("Follow-up delivery", "Stop and continue");
    expect(screen.getByText(/Changes are not undone/)).toBeVisible();
    change({ ...start, runs: [run("r2")] });
    expect(list("Follow-up delivery")).toHaveTextContent("Queue for next turn");
    await choose("Follow-up delivery", "Stop and continue");
    await write("Correct it");
    await click("Send");
    expect(post.mock.lastCall![1].followUp).toEqual({
      mode: "interrupt",
      runIds: ["r2"],
    });
  });
});

describe("ThreadView", () => {
  it("begins without a message", async () => {
    const change = openThread({ messages: [] });
    await write("Hello");
    await click("Send");
    expect(post).toHaveBeenLastCalledWith("th_1", {
      clientMessageId: expect.any(String),
      text: "Hello",
      to: ["codex"],
    });
    const { clientMessageId } = post.mock.lastCall![1];
    const first = message("m1", 1, { text: "Hello", clientMessageId });
    act(() => change({ messages: [first] }));
    expect(screen.getByText("Hello")).toBeVisible();
  });

  it("asks the agent that spoke last, or whoever the human chooses", async () => {
    openThread();
    await write("Why?");
    await click("Send");
    expect(post).toHaveBeenLastCalledWith(
      "th_1",
      expect.objectContaining({ text: "Why?", to: ["codex"] }),
    );

    await write("And you?");
    await ask("claude");
    await click("Send");
    expect(post).toHaveBeenLastCalledWith(
      "th_1",
      expect.objectContaining({ text: "And you?", to: ["claude"] }),
    );
  });

  it("shares what was selected with a new agent, and asks it next", async () => {
    vi.mocked(threadsApi.invite).mockResolvedValue({ participant: reviewer });
    openThread();

    await click("Invite");
    const dialog = within(screen.getByRole("dialog"));
    await choose("Agent", "claude");
    await userEvent.click(dialog.getByText("Session and history"));
    await userEvent.click(dialog.getByRole("radio", { name: "Selected" }));
    await userEvent.click(
      dialog.getByRole("checkbox", { name: /Use a cache/ }),
    );
    await userEvent.click(dialog.getByRole("button", { name: "Invite" }));
    expect(threadsApi.invite).toHaveBeenCalledWith(
      "th_1",
      expect.objectContaining({
        environmentId: "local",
        adapterId: "claude",
        cwd: "/work/porta",
        share: { mode: "selected", messageIds: ["m2"] },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The stream has not told this client about the new agent yet.
    await write("What do you think?");
    await click("Send");
    expect(post).toHaveBeenCalledWith(
      "th_1",
      expect.objectContaining({ to: ["reviewer"] }),
    );
  });

  /** Invites a third agent. The stream brings it a moment later. */
  const inviteReviewer = async (change: ReturnType<typeof openThread>) => {
    vi.mocked(threadsApi.invite).mockResolvedValue({ participant: reviewer });
    await click("Invite");
    const dialog = within(screen.getByRole("dialog"));
    await choose("Agent", "claude");
    await userEvent.click(dialog.getByRole("button", { name: "Invite" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const { participants: others, ...rest } = participants("codex", "claude");
    const thread = { ...rest, participants: [...others, reviewer] };
    act(() => change({ thread }));
    return thread;
  };

  it("completes only present agents and addresses just this message to the choice", async () => {
    const thread = {
      ...joining,
      participants: [...joining.participants, agent("gone", { leftAt: at(8) })],
    };
    openThread({ thread });
    await ask("Whoever wants to");
    await write("@");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    await userEvent.click(list("Who answers"));
    expect(screen.getByRole("listbox")).toHaveAccessibleName("Who answers");
    await userEvent.keyboard("cl");
    expect(screen.getByRole("listbox")).toHaveAccessibleName("Mention");
    await userEvent.keyboard("{Enter}");
    expect(post).not.toHaveBeenCalled();
    expect(receiver()).toBe("claude");
    await userEvent.keyboard("Review this{Enter}");
    expect(post.mock.lastCall![1]).toMatchObject({
      text: "@claude Review this",
      to: ["claude"],
    });
    expect(receiver()).toBe("Whoever wants to");
  });

  it("keeps both recipients when a mention is inserted before another one", async () => {
    openThread();
    await write("@codex review{Home}@cl{Tab}{Enter}");
    expect(post.mock.lastCall![1]).toMatchObject({
      text: "@claude @codex review",
      to: ["codex", "claude"],
    });
  });

  it("keeps a manual choice but drops a shorter handle completed to a second session", async () => {
    const thread = participants("codex", "claude", "codex-2");
    openThread({ thread });
    await ask("claude");
    await write("@codex");
    expect(receiver()).toBe("codex and claude");
    cleanup();
    openThread({ thread });
    await write("-2{Tab}Review this{Enter}");
    expect(post.mock.lastCall![1]).toMatchObject({
      text: "@codex-2 Review this",
      to: ["claude", "codex-2"],
    });
  });

  it("asks whoever a message names, also right after an invitation", async () => {
    const change = openThread();
    const thread = await inviteReviewer(change);
    await write("@claude is that right?");
    await click("Send");
    expect(post.mock.lastCall![1].to).toEqual(["claude"]);
    const asked = message("m3", 10, { to: ["claude"] });
    act(() => change({ thread, messages: [...ANSWERED, asked] }));

    // The human takes somebody else instead, and then names it.
    await ask("reviewer");
    expect(receiver()).toBe("reviewer");
    await write("@claude and you?");
    expect(receiver()).toBe("claude and reviewer");
    await click("Send");
    expect(post.mock.lastCall![1].to).toEqual(["reviewer", "claude"]);
  });

  it("leaves it open who answers when agents may join in since the invitation", async () => {
    const change = openThread();
    await ask("claude");
    const thread = await inviteReviewer(change);
    expect(receiver()).toBe("reviewer");
    const talk = { ...joining.discussion!, startedAt: at(10) };
    act(() => change({ thread: { ...thread, discussion: talk } }));
    expect(receiver()).toBe("Whoever wants to");
  });

  it("goes back to its suggestion when everybody who was chosen has left", async () => {
    const change = openThread({ thread: participants("codex", "claude") });
    const thread = await inviteReviewer(change);
    expect(receiver()).toBe("reviewer");
    act(() =>
      change({
        thread: {
          ...thread,
          participants: [
            ...thread.participants.slice(0, -1),
            { ...reviewer, leftAt: at(20) },
          ],
        },
      }),
    );
    await write("Go on");
    await click("Send");
    expect(post).toHaveBeenCalledWith(
      "th_1",
      expect.objectContaining({ to: ["codex"] }),
    );
  });

  it("asks nobody only while it can say so", async () => {
    const change = openThread();
    await ask("Nobody");
    await write("A note");
    await click("Send");
    expect(post.mock.calls[0][1].to).toEqual([]);

    await ask("Nobody");
    act(() => change({ thread: participants("codex") }));
    await write("Go on");
    await click("Send");
    expect(post.mock.calls[1][1].to).toEqual(["codex"]);
  });

  it("mentions an agent that reads along only next to the discussion", () => {
    const runs = [answered, offer];
    const change = openThread({ ...ANSWER, runs });
    expect(discussion()).toHaveTextContent("claude is reading along.");
    expect(screen.queryByRole("region", { name: /^claude: / })).toBeNull();

    const drafts = [{ runId: "r2", text: "It can be stale." }];
    act(() => change({ ...ANSWER, runs, drafts }));
    expect(discussion()).toHaveTextContent("The agents talk to each other.");
    expect(screen.getByText("It can be stale.")).toBeVisible();
  });

  it("shows who had nothing to add only if something happened", () => {
    const passed: Run = {
      ...offer,
      status: "completed",
      finishedAt: at(8),
    };
    const change = openThread({ ...ANSWER, runs: [answered, passed] });
    expect(discussion()).toHaveTextContent("No agent has anything to add.");
    expect(document.querySelectorAll(".message")).toHaveLength(2);

    act(() => change({ ...ANSWER, runs: [answered, { ...passed, steps: 2 }] }));
    expect(screen.getByText("claude had nothing to add.")).toBeVisible();
    expect(screen.getByRole("button", { name: /2 steps/ })).toBeVisible();
  });

  it("shows how much each agent wants to speak below the message", () => {
    const messages = [
      message("m1", 5, { text: "Any ideas?", toAnybody: true }),
    ];
    const bid = (
      participantId: string,
      confidence?: number,
      more = {},
    ): Run => ({
      ...offer,
      id: `bid-${participantId}`,
      participantId,
      triggerId: "m1",
      messageIds: ["m1"],
      bid: {},
      ...(confidence !== undefined
        ? { status: "completed", finishedAt: at(8), bid: { confidence } }
        : {}),
      ...more,
    });
    const change = openThread({
      thread: joining,
      messages,
      runs: [bid("codex"), bid("claude")],
    });
    const become = (...runs: Run[]) =>
      act(() => change({ thread: joining, messages, runs }));
    const question = within(document.getElementById("m1")!);
    expect(discussion()).toHaveTextContent(
      "codex and claude are reading along.",
    );
    expect(question.getByText("To any agent")).toBeVisible();
    expect(question.queryByRole("note")).toBeNull();

    become(bid("codex", 0.3), bid("claude"));
    expect(discussion()).toHaveTextContent("claude is reading along.");
    expect(question.getByRole("note")).toHaveTextContent(/^codex 0.3$/);

    become(bid("codex", 0.3), bid("claude", 0.85));
    expect(discussion()).toHaveTextContent("The agents talk to each other.");
    expect(
      question.getByRole("note", { name: /wants to speak/ }),
    ).toHaveTextContent("claude 0.85 · codex 0.3");

    // Nobody answers, and the numbers say why.
    become(bid("codex", 0.1), bid("claude", 0));
    expect(discussion()).toHaveTextContent(
      "Nobody speaks, because all numbers are below 0.3.",
    );
    expect(question.getByRole("note")).toHaveTextContent(
      "codex 0.1 · claude 0.0",
    );
    expect(document.querySelectorAll(".message")).toHaveLength(1);

    become(bid("codex", 0.1, { steps: 1 }), bid("claude", 0));
    expect(
      screen.getByText("codex said how much it wants to speak."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /1 step/ })).toBeVisible();
  });

  it("does not say that the agents rest while one is about to be offered a turn", () => {
    openThread({ ...ANSWER, runs: [answered] });
    expect(discussion()).toHaveTextContent("The agents talk to each other.");
  });

  it("says on whose tokens a budget cannot rely", async () => {
    const change = openThread({ thread: participants("codex", "claude") });
    await click("Let them discuss");
    const guess = "Antigravity does not report its tokens.";
    expect(discussion()).not.toHaveTextContent(guess);
    act(() => change({ thread: participants("codex", "antigravity") }));
    expect(discussion()).toHaveTextContent(guess);
  });

  it("suggests a discussion when an agent has spoken to another one", () => {
    const [asked, said] = ANSWER.messages!;
    const messages = [asked, { ...said, to: ["claude"] }];
    const change = openThread({ messages, runs: [answered] });
    expect(discussion()).toHaveTextContent("codex spoke to claude.");
    const reading = { ...offer, optional: undefined };
    act(() => change({ messages, runs: [answered, reading] }));
    expect(discussion()).not.toHaveTextContent("codex spoke to claude.");
    // It had nothing to say to that.
    const passed = {
      ...reading,
      status: "completed",
      finishedAt: at(8),
    } as const;
    act(() => change({ messages, runs: [answered, passed] }));
    expect(discussion()).not.toHaveTextContent("codex spoke to claude.");
  });

  it("previews /goal instead of sending it as a chat, and only clears on Start", async () => {
    openThread({ thread: participants("codex", "claude") });
    await write("/goal Test the cache");
    await click("Send");
    expect(screen.getByLabelText("Goal")).toHaveValue("Test the cache");
    await click("Cancel");
    expect(composer()).toHaveValue("/goal Test the cache");
    await click("Send");
    await userEvent.type(screen.getByLabelText("Hours (optional)"), "8");
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "start",
      open: true,
      minConfidence: 0.3,
      goal: "Test the cache",
      durationMinutes: 480,
    });
    expect(post).not.toHaveBeenCalled();
    expect(composer()).toHaveValue("");
  });

  describe("while agents join in by themselves", () => {
    it("adds /goal to a running eight-hour session without stopping or changing how they speak", async () => {
      openThread({
        thread: {
          ...joining,
          discussion: {
            ...joining.discussion!,
            maxTurns: undefined,
            durationMinutes: 480,
            minConfidence: 0,
            tokenBudget: 9321,
          },
        },
      });
      await write("/goal Test the cache");
      await click("Send");
      expect(
        screen.getByRole("radio", { name: "also join in by themselves" }),
      ).toBeChecked();
      expect(screen.getByLabelText("Hours (optional)")).toHaveValue(8);
      expect(screen.getByLabelText("Turns (optional)")).toHaveValue(null);
      expect(screen.getByLabelText("Least number to speak")).toHaveValue(0);
      await click("Save");
      expect(threadsApi.discuss).toHaveBeenCalledTimes(1);
      expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
        action: "change",
        goal: "Test the cache",
        open: true,
        minConfidence: 0,
        durationMinutes: 480,
        tokenBudget: 9321,
      });
      expect(post).not.toHaveBeenCalled();
      expect(composer()).toHaveValue("");
    });

    const paused: ThreadSnapshot["thread"] = {
      ...joining,
      discussion: { ...joining.discussion!, status: "paused" },
    };

    it("asks nobody in particular, or whoever the human chooses", async () => {
      openThread({ thread: joining });
      expect(receiver()).toBe("Whoever wants to");
      await write("Any ideas?");
      await click("Send");
      expect(post.mock.lastCall![1].to).toEqual([]);

      await write("And you?");
      await ask("claude");
      await click("Send");
      expect(post.mock.lastCall![1].to).toEqual(["claude"]);

      await write("And both of you?");
      await ask("Everyone");
      await click("Send");
      expect(post.mock.lastCall![1].to).toEqual(["codex", "claude"]);
      expect(receiver()).toBe("Everyone");

      await write("@codex is wrong");
      expect(receiver()).toBe("codex");
      await ask("Whoever wants to");
      await click("Send");
      expect(post.mock.lastCall![1].to).toEqual([]);
      expect(receiver()).toBe("Whoever wants to");
    });

    const withDriver = {
      ...joining,
      participants: joining.participants.map((p) =>
        p.id === "codex" ? { ...p, agent: { ...p.agent!, driver: true } } : p,
      ),
    };

    it("keeps Whoever over the Driver across sends and reloads until another choice", async () => {
      openThread({ thread: withDriver });
      expect(receiver()).toBe("codex");
      await ask("Everyone (parallel)");
      await ask("Whoever wants to");
      await write("Any ideas?");
      await click("Send");
      expect(post.mock.lastCall![1].to).toEqual([]);
      expect(receiver()).toBe("Whoever wants to");
      cleanup();
      openThread({ thread: withDriver });
      expect(receiver()).toBe("Whoever wants to");
      await write("And this?");
      await click("Send");
      expect(post.mock.lastCall![1].to).toEqual([]);
      await write("@claude What about you?");
      await click("Send");
      expect(post.mock.lastCall![1].to).toEqual(["claude"]);
      expect(receiver()).toBe("Whoever wants to");
      await replyTo("m2");
      expect(receiver()).toBe("codex");
      await write("Why?");
      await click("Send");
      expect(receiver()).toBe("Whoever wants to");
      await ask("Everyone");
      await write("All of you");
      await click("Send");
      expect(receiver()).toBe("Everyone");
      expect(post.mock.lastCall![1].to).toEqual(["codex", "claude"]);
      expect(post.mock.lastCall![1].parallel).toBeUndefined();
    });

    it("never turns Whoever into a note when a discussion pauses or the group changes", async () => {
      const change = openThread({ thread: withDriver });
      await write("Who knows?");
      await ask("Whoever wants to");
      change({ thread: { ...withDriver, discussion: paused.discussion } });
      expect(receiver()).toBe("codex");
      change({ thread: withDriver });
      expect(receiver()).toBe("Whoever wants to");
      change({
        thread: {
          ...withDriver,
          participants: [...withDriver.participants, reviewer],
        },
      });
      expect(receiver()).toBe("codex");
    });

    it.each(["Volunteers", "Everyone", "Everyone (parallel)"])(
      "keeps %s over the Driver when returning without an active discussion",
      async (label) => {
        const thread = { ...withDriver, discussion: undefined };
        openThread({ thread });
        await ask(label);
        cleanup();
        const change = openThread({ thread });
        expect(receiver()).toBe(label);
        await write("Check the cache");
        await click("Send");
        expect(post.mock.lastCall![1].to).toEqual(["codex", "claude"]);
        expect(!!post.mock.lastCall![1].parallel).toBe(
          label === "Everyone (parallel)",
        );
        expect(!!post.mock.lastCall![1].volunteers).toBe(
          label === "Volunteers",
        );
        change({ thread: withDriver });
        change({ thread: { ...withDriver, discussion: paused.discussion } });
        expect(receiver()).toBe(label);

        await write("@claude What do you think?");
        expect(receiver()).toBe("claude");
        await click("Send");
        expect(post.mock.lastCall![1].volunteers).toBeUndefined();
        expect(receiver()).toBe(label);
        await replyTo("m2");
        expect(receiver()).toBe("codex");
        await write("Why?");
        await click("Send");
        expect(receiver()).toBe(label);

        change({
          thread: {
            ...thread,
            participants: [...thread.participants, reviewer],
          },
        });
        expect(receiver()).toBe("codex");
      },
    );

    it("does not send a draft reply to Everyone when its source is on an older page", async () => {
      const thread = { ...withDriver, discussion: undefined };
      const source = message("old", 7, { authorId: "claude", text: "Hi" });
      openThread({ thread, messages: [...ANSWERED, source] });
      await ask("Everyone");
      await write("Both of you");
      await click("Send");
      await replyTo("old");
      await write("Why?");
      cleanup();
      openThread({
        thread,
        messages: [message("m9", 10)],
        hasMoreMessages: true,
      });
      expect(receiver()).toBe("claude");
      await click("Send");
      expect(post.mock.lastCall![1].to).toEqual(["claude"]);
      expect(post.mock.lastCall![1].replyTo).toEqual({ messageId: "old" });
      expect(receiver()).toBe("Everyone");
    });

    it("does not carry parallel delivery to a smaller group", async () => {
      openThread({ thread: participants("codex", "claude", "reviewer") });
      await ask("Everyone (parallel)");
      await write("Check this");
      await click("Send");
      cleanup();
      openThread({
        thread: {
          ...snapshot().thread,
          participants: [
            ...snapshot().thread.participants,
            agent("reviewer", { leftAt: at(10) }),
          ],
        },
        messages: [message("m3", 9, { to: ["codex", "claude", "reviewer"] })],
      });
      expect(receiver()).toBe("Everyone");
    });

    it("keeps parallel delivery after editing a failed mention", async () => {
      openThread({ thread: withDriver });
      await ask("Everyone (parallel)");
      await write("Check it");
      await click("Send");
      post.mockRejectedValueOnce(new Error("Offline"));
      await write("@claude Why?");
      await click("Send");
      await screen.findByText("Failed to send: Offline");
      await click("Edit");
      expect(receiver()).toBe("claude");
      await click("Send");
      expect(receiver()).toBe("Everyone (parallel)");
    });

    it("orders Everyone by default, and remembers the explicit parallel choice", async () => {
      openThread({ thread: joining });
      await ask("Everyone (parallel)");
      await write("Separate opinions");
      await click("Send");
      expect(post.mock.lastCall![1]).toMatchObject({
        to: ["codex", "claude"],
        parallel: true,
      });
      cleanup();
      openThread({ thread: joining });
      expect(receiver()).toBe("Everyone (parallel)");
      await ask("Everyone");
      await write("Discuss in order");
      await click("Send");
      expect(post.mock.lastCall![1].parallel).toBeUndefined();
    });

    it("remembers Everyone without a draft until a different choice is made", async () => {
      openThread({ thread: joining });
      await ask("Everyone");
      await write("First");
      await click("Send");
      cleanup();
      openThread({ thread: joining });
      expect(receiver()).toBe("Everyone");
      await write("Again");
      await click("Send");
      expect(post.mock.lastCall![1].to).toEqual(["codex", "claude"]);
      await ask("Whoever wants to");
      expect(receiver()).toBe("Whoever wants to");
      await write("Next");
      await click("Send");
      expect(post.mock.lastCall![1].to).toEqual([]);
      cleanup();
      openThread({ thread: joining });
      expect(receiver()).toBe("Whoever wants to");
    });

    it("suggests an agent again when they pause", async () => {
      const change = openThread({ thread: joining });
      await write("Any ideas?");
      // The human has thought better of it.
      await ask("claude");
      await ask("Whoever wants to");
      act(() => change({ thread: paused }));
      expect(receiver()).toBe("codex");
      act(() => change({ thread: joining }));
      expect(receiver()).toBe("Whoever wants to");
    });

    it("only calls a message a note when nobody can answer it", () => {
      const messages = [
        message("m1", 5, { toAnybody: true }),
        message("m2", 6),
      ];
      openThread({ thread: paused, messages });
      const labelled = (id: string, label: string) =>
        within(document.getElementById(id)!).getByText(label);
      expect(labelled("m1", "To any agent")).toBeVisible();
      expect(labelled("m2", "Note")).toBeVisible();
    });

    it("does not make a note of a message that comes back", async () => {
      post.mockRejectedValueOnce(new Error("The connection was lost."));
      const change = openThread({ thread: joining });
      await write("Any ideas?");
      await click("Send");
      await screen.findByText("Failed to send: The connection was lost.");
      await click("Edit");
      expect(receiver()).toBe("Whoever wants to");
      act(() => change({ thread: paused }));
      expect(receiver()).toBe("codex");
    });
  });

  it("has the settings of a single agent in the message field, like a chat with Antigravity", async () => {
    const controls = () =>
      within(document.querySelector<HTMLElement>(".chat-input-bottom-right")!)
        .getAllByRole("combobox")
        .map((element) => element.getAttribute("aria-label"));
    const change = openThread({ thread: participants("codex") });
    expect(controls()).toEqual(["Model", "Access"]);
    await choose("Model", "Large 2");
    await choose("Access", "Edit files");
    expect(vi.mocked(threadsApi.updateParticipant).mock.calls).toEqual([
      ["th_1", "codex", { model: "large" }],
      ["th_1", "codex", { access: "edit" }],
    ]);
    act(() => change({ thread: participants("codex", "claude") }));
    expect(controls()).toEqual(["Who answers"]);
  });

  it("keeps a pending permission change and its error when the phone dialog closes", async () => {
    vi.stubGlobal("innerWidth", 390);
    try {
      let fail!: () => void;
      vi.mocked(threadsApi.updateParticipant).mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = () => reject(new Error("Access update failed."));
        }),
      );
      openThread({ thread: participants("codex") });
      await write("Test it");
      await click("Participants and settings");
      await choose("Access", "Edit files");
      await click("Close");
      const send = screen.getByRole("button", { name: "Send" });
      expect(send).toBeDisabled();
      fail();
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Access update failed.",
      );
      expect(send).toBeEnabled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not say which model an agent has that goes on with its own session", async () => {
    const goingOn = agent("codex", {
      agent: { ...agent("codex").agent!, joinedAfterTurn: "t1" },
    });
    openThread({
      thread: { ...snapshot().thread, participants: [human, goingOn] },
    });
    await userEvent.click(list("Model"));
    expect(offered()).toEqual(["Large 2For complex work", "Small 2"]);
    expect(list("Model")).toHaveTextContent(/^Model/);
  });

  it("warns of an agent that Porta cannot tell to ask", async () => {
    const machine = environment();
    const [codex, claude] = machine.agents;
    const capabilities = { ...claude.capabilities, accessLevels: [] };
    openThread({}, [
      { ...machine, agents: [codex, { ...claude, capabilities }] },
    ]);
    await click("Let them discuss");
    expect(discussion()).toHaveTextContent(
      "claude only goes by its own settings",
    );
  });

  it("moves the focus for a reply, but not again while an agent works", async () => {
    const working = {
      runs: [run("r1", { status: "waiting" })],
      approvals: [question],
    };
    const change = openThread(working);
    await replyTo("m2");
    expect(composer()).toHaveFocus();

    const answer = screen.getByRole("textbox", { name: "Custom answer" });
    await userEvent.type(answer, "SQ");
    act(() => change({ ...working, drafts: [{ runId: "r1", text: "I" }] }));
    expect(answer).toHaveFocus();
    await userEvent.keyboard("Lite");
    expect(answer).toHaveValue("SQLite");
    expect(composer()).toHaveValue("");
  });

  /** Replies to a passage of the second message. */
  const quote = async () => {
    const selection = vi.spyOn(window, "getSelection").mockReturnValue({
      anchorNode: document.querySelector("#m2 p"),
      toString: () => "a cache",
    } as unknown as Selection);
    await replyTo("m2");
    selection.mockRestore();
  };

  it("quotes the selected text in a reply to its author", async () => {
    openThread();
    await quote();
    await write("Why?");
    await click("Send");
    expect(post).toHaveBeenCalledWith(
      "th_1",
      expect.objectContaining({
        to: ["codex"],
        replyTo: { messageId: "m2", quote: "a cache" },
      }),
    );
  });

  it("shows a quote although its message is not on the page", async () => {
    post.mockRejectedValueOnce(new Error("The connection was lost."));
    const change = openThread();
    await quote();
    await write("Why?");
    await click("Send");
    await screen.findByText("Failed to send: The connection was lost.");
    // Somebody opens the thread again, and it has become long.
    act(() => change({ messages: [message("m3", 11)], hasMoreMessages: true }));
    expect(screen.getByText("a cache")).toBeVisible();

    await click("Edit");
    expect(screen.getByText("a cache")).toBeVisible();
    await click("Do not reply to this message");
    expect(screen.queryByText("a cache")).toBeNull();
    await click("Send");
    expect(post.mock.lastCall![1].replyTo).toBeUndefined();

    const replyToOld = { messageId: "m2", quote: "a cache" };
    act(() =>
      change({ messages: [message("m4", 12, { replyTo: replyToOld })] }),
    );
    expect(
      within(document.getElementById("m4")!).getByText("a cache"),
    ).toBeVisible();
  });

  it("shows whom a message went to, and what it quotes right below", () => {
    const replyTo = { messageId: "m2", quote: "a cache" };
    const native = { participantId: "claude", turnId: "t1" };
    openThread({
      messages: [
        ...ANSWERED,
        message("m3", 7, { to: ["codex", "claude"], replyTo }),
        message("m4", 8),
        message("m5", 9, { native }),
      ],
    });
    const shown = (id: string, text: string) =>
      expect(
        within(document.getElementById(id)!).getByText(text),
      ).toBeVisible();
    shown("m3", "To codex, claude");
    shown("m3", "a cache");
    shown("m4", "Note");
    // Written in the agent's own client.
    shown("m5", "To claude");
  });

  it("answers a request apart from the chat", async () => {
    openThread({
      runs: [run("r1", { status: "waiting" })],
      approvals: [
        {
          id: "a1",
          runId: "r1",
          participantId: "codex",
          status: "pending",
          requestedAt: at(7),
          request: {
            id: "native-1",
            kind: "command",
            title: "Run this command?",
            subject: "pnpm test",
            options: [
              { id: "allow", intent: "allow", label: "Allow" },
              { id: "deny", intent: "deny", label: "Deny" },
            ],
          },
        },
      ],
    });
    await click("Deny");
    expect(threadsApi.respond).toHaveBeenCalledWith("th_1", "a1", {
      optionId: "deny",
    });
    expect(post).not.toHaveBeenCalled();
  });

  it("keeps a message that could not be sent and sends the same one again", async () => {
    post.mockRejectedValueOnce(new Error("The connection was lost."));
    const change = openThread();
    await write("Why?");
    await click("Send");
    expect(
      await screen.findByText("Failed to send: The connection was lost."),
    ).toBeVisible();
    post.mockResolvedValue({ message: message("m3", 11) });
    await click("Send again");

    const [first, second] = post.mock.calls.map(([, body]) => body);
    expect(second).toEqual(first);
    // The stream has not brought it yet.
    expect(screen.getAllByText("Why?")).toHaveLength(1);
    const { clientMessageId } = first;
    act(() =>
      change({
        messages: [
          ...ANSWERED,
          message("m3", 11, { text: "Why?", clientMessageId }),
        ],
      }),
    );
    expect(screen.getAllByText("Why?")).toHaveLength(1);
  });

  it("takes a message back into the composer, in front of what is there", async () => {
    post.mockRejectedValueOnce(new Error("It is too long."));
    openThread();
    await replyTo("m2");
    await write("Why?");
    await ask("Everyone");
    await click("Send");
    await screen.findByText("Failed to send: It is too long.");
    await write("And how?");
    await click("Edit");

    expect(screen.queryByText("Failed to send: It is too long.")).toBeNull();
    expect(composer()).toHaveValue("Why?\n\nAnd how?");
    expect(composer()).toHaveFocus();
    await click("Send");
    expect(post).toHaveBeenLastCalledWith("th_1", {
      ...post.mock.calls[0][1],
      clientMessageId: expect.any(String),
      text: "Why?\n\nAnd how?",
    });
  });

  it("keeps the reply that was chosen since, unless the message has its own", async () => {
    openThread();
    const failAndEdit = async () => {
      post.mockRejectedValueOnce(new Error("It is too long."));
      await write("Why?");
      await click("Send");
      await screen.findByText("Failed to send: It is too long.");
      await replyTo("m2");
      await click("Edit");
      await click("Send");
      return post.mock.lastCall![1].replyTo;
    };
    expect(await failAndEdit()).toEqual({ messageId: "m2" });
    await replyTo("m1");
    expect(await failAndEdit()).toEqual({ messageId: "m1" });
  });

  it("still knows whom a message is for after a look at another chat", async () => {
    const lookElsewhere = () => {
      cleanup();
      openThread();
    };
    openThread();
    await write("Then drop the old column");
    await replyTo("m1");
    await ask("claude");
    lookElsewhere();
    await click("Send");
    expect(post).toHaveBeenLastCalledWith("th_1", {
      clientMessageId: expect.any(String),
      text: "Then drop the old column",
      to: ["claude"],
      replyTo: { messageId: "m1" },
    });

    lookElsewhere();
    await write("Why?");
    await click("Send");
    expect(post).toHaveBeenLastCalledWith("th_1", {
      clientMessageId: expect.any(String),
      text: "Why?",
      to: ["codex"],
    });
  });

  it("knows only who is new when nothing was written before a look at another chat", async () => {
    const thread = await inviteReviewer(openThread());
    await replyTo("m1");
    cleanup();
    openThread({ thread });
    await write("Why?");
    await click("Send");
    expect(post).toHaveBeenLastCalledWith("th_1", {
      clientMessageId: expect.any(String),
      text: "Why?",
      to: ["reviewer"],
    });
  });

  it("puts nothing back while pictures are on their way out", async () => {
    post.mockRejectedValueOnce(new Error("It is too long."));
    openThread();
    await write("First");
    await click("Send");
    await screen.findByText("Failed to send: It is too long.");

    let prepare!: () => void;
    const { readAsDataURL } = FileReader.prototype;
    vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementationOnce(
      function (this: FileReader, blob) {
        prepare = () => readAsDataURL.call(this, blob);
      },
    );
    await write("Second");
    pick(image("a"));
    await click("Send");
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit).toBeDisabled();
    prepare();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    await userEvent.click(edit);
    expect(composer()).toHaveValue("First");
  });

  it("sends pictures, with words or without", async () => {
    openThread();
    pick(image("a"), image("b", "image/jpeg"));
    await write("What is wrong here?");
    await click("Send");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenLastCalledWith(
      "th_1",
      expect.objectContaining({
        text: "What is wrong here?",
        images: [uploaded("a"), uploaded("b", "image/jpeg")],
      }),
    );
    expect(composer()).toHaveValue("");
    expect(previews()).toHaveLength(0);

    pick(image("c"));
    await click("Send");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post).toHaveBeenLastCalledWith(
      "th_1",
      expect.objectContaining({ text: "", images: [uploaded("c")] }),
    );
  });

  it("keeps everything when a picture is no good", async () => {
    openThread();
    pick(
      new File([new Uint8Array(1024 * 1024 + 1)], "x.gif", {
        type: "image/gif",
      }),
    );
    await write("Look");
    await click("Send");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "GIF and SVG attachments must stay under",
    );
    expect(post).not.toHaveBeenCalled();
    expect(composer()).toHaveValue("Look");
    expect(previews()).toHaveLength(1);
  });

  it("puts the pictures of a message back, next to the new ones", async () => {
    post.mockRejectedValueOnce(new Error("The connection was lost."));
    openThread();
    pick(image("a", "image/webp"));
    await click("Send");
    await screen.findByText("Failed to send: The connection was lost.");
    expect(
      [...document.querySelectorAll(".message.user img")].at(-1),
    ).toHaveAttribute("src", `data:image/webp;base64,${btoa("a")}`);

    pick(image("b"));
    await click("Edit");
    expect(previews()).toHaveLength(2);
    await click("Send");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.lastCall![1].images).toEqual([
      uploaded("a", "image/webp"),
      uploaded("b"),
    ]);
  });

  it("does not lose a picture when that makes too many", async () => {
    post.mockRejectedValueOnce(new Error("The connection was lost."));
    openThread();
    pick(...["a", "b", "c", "d"].map((name) => image(name)));
    await click("Send");
    await screen.findByText("Failed to send: The connection was lost.");
    pick(...["x", "y", "z"].map((name) => image(name)));
    await click("Edit");
    expect(previews()).toHaveLength(7);

    const tooMany = "A message can have at most 5 pictures.";
    await click("Send");
    expect(screen.getByRole("alert")).toHaveTextContent(tooMany);
    expect(post).toHaveBeenCalledTimes(1);
    pick(image("one more"));
    expect(previews()).toHaveLength(7);

    for (let i = 0; i < 2; i++)
      await userEvent.click(
        screen.getAllByRole("button", { name: "Remove picture" })[0],
      );
    await click("Send");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.lastCall![1].images).toEqual(
      ["c", "d", "x", "y", "z"].map((name) => uploaded(name)),
    );
  });

  it("shows the pictures of a message, and names them in a reply", async () => {
    vi.mocked(threadsApi.imageUrl).mockImplementation(
      (threadId, imageId) => `/${threadId}/${imageId}`,
    );
    const picture = (id: string) => ({ id, mimeType: "image/png", bytes: 1 });
    openThread({
      messages: [
        message("m1", 5, {
          text: "",
          images: [picture("a.png"), picture("b.png")],
        }),
        message("m2", 6, { authorId: "codex", text: "A crab." }),
        message("m3", 7, { replyTo: { messageId: "m1" } }),
      ],
    });
    const first = document.getElementById("m1")!;
    const sources = [...first.querySelectorAll("img")].map((img) =>
      img.getAttribute("src"),
    );
    expect(sources).toEqual(["/th_1/a.png", "/th_1/b.png"]);
    expect(within(first).queryByRole("button", { name: "Copy" })).toBeNull();
    expect(
      within(document.getElementById("m3")!).getByText("2 pictures"),
    ).toBeVisible();

    await replyTo("m1");
    expect(screen.getAllByText("2 pictures")).toHaveLength(2);
    await click("Invite");
    await choose("Agent", "claude");
    await userEvent.click(screen.getByText("Session and history"));
    await userEvent.click(screen.getByRole("radio", { name: "Selected" }));
    expect(
      screen.getByRole("checkbox", { name: "You 2 pictures" }),
    ).toBeVisible();
  });

  it("says when pictures of a session could not be copied", () => {
    openThread({
      messages: [
        message("m1", 5, { text: "", missingImages: 1 }),
        message("m2", 6, { authorId: "codex", text: "A crab." }),
        message("m3", 7, { missingImages: 2, replyTo: { messageId: "m1" } }),
      ],
    });
    const bubble = (id: string) => within(document.getElementById(id)!);
    expect(
      bubble("m1").getByText("Porta could not copy a picture of this message."),
    ).toBeVisible();
    expect(
      bubble("m3").getByText(
        "Porta could not copy 2 pictures of this message.",
      ),
    ).toBeVisible();
    expect(bubble("m3").getByText("Picture")).toBeVisible();
    expect(bubble("m2").queryByText(/could not copy/)).toBeNull();
  });

  it.each([
    ["laptop", [environment({ id: "env_1", name: "laptop", kind: "remote" })]],
    ["another machine", []], // The list of machines is not here yet.
  ])("only names the pictures on %s", async (machine, environments) => {
    const picture = (name: string) => `![${name}](file:///home/me/${name}.png)`;
    const steps = (runId: string, name: string): RunActivity[] => [
      {
        id: "1",
        runId,
        item: { kind: "agent_message", text: picture(`${name} note`) },
      },
      {
        id: "2",
        runId,
        item: {
          kind: "tool",
          category: "read",
          summary: picture(`${name} step`),
        },
      },
    ];
    vi.mocked(threadsApi.runActivity).mockResolvedValue({
      activity: steps("r1", "earlier"),
    });
    const codex = agent("codex", {
      agent: { environmentId: "env_1", adapterId: "codex", access: "ask" },
    });
    openThread(
      {
        thread: {
          ...snapshot().thread,
          participants: [human, codex, agent("claude")],
        },
        messages: [
          message("m1", 5, {
            text: picture("question"),
            native: { participantId: "codex", turnId: "t1" },
          }),
          message("m2", 6, { authorId: "codex", text: picture("answer") }),
          message("m3", 7, { authorId: "claude", text: picture("server") }),
          message("m4", 8, { text: picture("human") }),
        ],
        runs: [
          run("r1", {
            status: "completed",
            finishedAt: at(6),
            replyId: "m2",
            steps: 2,
          }),
          run("r2", { createdAt: at(9) }),
        ],
        activity: steps("r2", "live"),
        drafts: [{ runId: "r2", text: picture("draft") }],
      },
      environments,
    );
    const expectNamed = async (...names: string[]) => {
      for (const name of names) {
        const text = `${name} (/home/me/${name}.png on ${machine})`;
        expect(await screen.findByText(text)).toBeVisible();
      }
    };
    await expectNamed("question", "answer", "draft");
    await userEvent.click(buttonIn("m2", "2 steps")!);
    await expectNamed("earlier note", "earlier step");
    await choose("Turn", "codex");
    await expectNamed("live note", "live step");
    const loaded = screen.getAllByRole<HTMLImageElement>("img");
    expect(loaded.map(({ alt }) => alt)).toEqual(["server", "human"]);
  });

  describe("the work of the agents", () => {
    const loadSteps = vi.mocked(threadsApi.runActivity);
    const step = (runId: string, command: string): RunActivity => ({
      id: `${runId}-${command}`,
      runId,
      item: { kind: "command", command, status: "done" },
    });
    /** Codex has answered. Claude has the next question. */
    const first = run("r1", { ...answered, steps: 1 });
    const second = run("r2", { participantId: "claude", createdAt: at(7) });
    const panel = () => screen.queryByRole("complementary", { name: "Work" });
    const inPanel = () => within(panel()!);
    /** Whose turn the panel shows, and what there is to know about it. */
    const shownTurn = () => [
      list("Turn").querySelector(".model-selector-label")!.textContent?.trim(),
      document.querySelector(".turn-picker > .hint")!.textContent,
    ];
    const lineOf = (name: string) =>
      within(
        screen.getByRole("region", { name: new RegExp(`^${name}: `) }),
      ).getByTitle("Show activity");

    beforeEach(() => {
      vi.stubGlobal("innerWidth", 1440);
      loadSteps.mockImplementation(async (_, runId) => ({
        activity: [step(runId, "make")],
      }));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("shows Activity when the selected tab is unavailable without losing it", async () => {
      openThread({ tasks: [], artifacts: [] });
      await click("Work");
      await userEvent.click(inPanel().getByRole("tab", { name: "Artifacts" }));
      cleanup();
      openThread({ tasks: [], artifacts: undefined, runs: [first] });
      expect(await inPanel().findByText("make")).toBeVisible();
      expect(buttonIn("m2", "1 step")).toHaveAttribute("aria-current", "true");
      cleanup();
      openThread({ tasks: [], artifacts: [] });
      expect(inPanel().getByRole("tabpanel")).toHaveAccessibleName("Artifacts");
    });

    it("stands apart from the conversation, and is loaded once somebody looks", async () => {
      openThread({ runs: [first] });
      const conversation = document.querySelector<HTMLElement>(".work-main")!;
      expect(panel()).toBeNull();
      expect(loadSteps).not.toHaveBeenCalled();

      const line = buttonIn("m2", "1 step")!;
      await userEvent.click(line);
      expect(await inPanel().findByText("make")).toBeVisible();
      expect(shownTurn()[0]).toMatch(/^codex · /);
      expect(shownTurn()[1]).toBe("1 step");
      // It says what the turn was about.
      expect(inPanel().getByText("Speed it up")).toBeVisible();
      expect(within(conversation).queryByText("make")).toBeNull();
      expect(line).toHaveAttribute("aria-current", "true");

      await click("Close work");
      expect(panel()).toBeNull();
      expect(line).not.toHaveAttribute("aria-current");
      await userEvent.click(line);
      expect(inPanel().getByText("make")).toBeVisible();
      expect(loadSteps).toHaveBeenCalledExactlyOnceWith("th_1", "r1");
    });

    it("stays at the turn that the human has opened, also when that ends", async () => {
      const running = { runs: [first, second], activity: [step("r2", "ls")] };
      const change = openThread(running);
      await userEvent.click(lineOf("claude"));
      expect(shownTurn()).toEqual(["claude", "Thinking… · 1 step"]);
      expect(inPanel().queryByText(/did not finish/)).toBeNull();
      await userEvent.click(inPanel().getByText("ls"));

      // More steps, and somebody else begins.
      const third = run("r3", { createdAt: at(8), status: "running" });
      const activity = [step("r2", "ls"), step("r2", "pwd"), step("r3", "cat")];
      act(() => change({ runs: [first, second, third], activity }));
      expect(shownTurn()).toEqual(["claude", "Thinking… · 2 steps"]);
      expect(inPanel().getByText("pwd")).toBeVisible();
      expect(inPanel().queryByText("cat")).toBeNull();
      expect(loadSteps).not.toHaveBeenCalled();

      // The page has missed the last step, and what it has stays until then.
      let load!: (steps: { activity: RunActivity[] }) => void;
      loadSteps.mockReturnValue(new Promise((resolve) => (load = resolve)));
      const over = { ...second, steps: 3, finishedAt: at(9) };
      act(() =>
        change({ runs: [first, { ...over, status: "completed" }, third] }),
      );
      expect(shownTurn()[0]).toMatch(/^claude · /);
      expect(shownTurn()[1]).toBe("3 steps");
      expect(loadSteps).toHaveBeenCalledExactlyOnceWith("th_1", "r2");
      const all = [step("r2", "ls"), step("r2", "pwd"), step("r2", "whoami")];
      await act(async () => load({ activity: all }));
      // They fold into one line, which is open: the human has opened one.
      expect(
        screen.getByRole("button", { name: /^3 commands/ }),
      ).toHaveAttribute("aria-expanded", "true");
      expect(inPanel().getByText("whoami")).toBeVisible();
      expect(shownTurn()[1]).toBe("3 steps");
    });

    it("begins with whoever works, and has a list of all turns", async () => {
      const change = openThread({ runs: [first], messages: ANSWERED });
      await click("Work");
      expect(shownTurn()[0]).toMatch(/^codex · /);
      await click("Work");
      expect(panel()).toBeNull();

      const waiting = run("r3", { status: "queued", createdAt: at(8) });
      act(() =>
        change({
          runs: [first, second, waiting],
          activity: [step("r2", "ls")],
        }),
      );
      await click("Work");
      expect(shownTurn()[0]).toBe("claude");
      await userEvent.click(list("Turn"));
      expect(offered()).toEqual([
        "codexStarting…",
        "claudeThinking…",
        expect.stringMatching(/^codex · .*1 step$/),
      ]);
      await userEvent.click(screen.getAllByRole("option")[2]);
      expect(await inPanel().findByText("make")).toBeVisible();
      expect(inPanel().queryByText("ls")).toBeNull();
      expect(buttonIn("m2", "1 step")).toHaveAttribute("aria-current", "true");
    });

    it("has nothing to show before an agent has begun, and then shows it", () => {
      localStorage.setItem("porta:work", "open");
      const change = openThread({ messages: [] });
      expect(inPanel().getByText("No activity yet")).toBeVisible();
      act(() => change({ runs: [second] }));
      expect(shownTurn()[0]).toBe("claude");
      expect(inPanel().getByText("No steps yet.")).toBeVisible();
    });

    it("says so when a turn ends without a step", async () => {
      const change = openThread({ runs: [first, second] });
      await userEvent.click(lineOf("claude"));
      expect(inPanel().getByText("No steps yet.")).toBeVisible();

      const over = run("r2", {
        ...second,
        status: "completed",
        finishedAt: at(8),
      });
      act(() => change({ runs: [first, over] }));
      expect(inPanel().getByText("No steps.")).toBeVisible();
      expect(shownTurn()[1]).toBe("");
      await userEvent.click(list("Turn"));
      expect(offered()).toEqual([
        list("Turn").querySelector(".model-selector-label")!.textContent?.trim(),
        expect.stringMatching(/^codex · .*1 step$/),
      ]);
      expect(loadSteps).not.toHaveBeenCalled();
    });

    it("says why the steps are not there, and can try again", async () => {
      loadSteps.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      openThread({ runs: [first] });
      await userEvent.click(buttonIn("m2", "1 step")!);
      expect(await inPanel().findByRole("alert")).toHaveTextContent(
        "Porta cannot be reached.",
      );
      await click("Try again");
      expect(await inPanel().findByText("make")).toBeVisible();
      expect(inPanel().queryByRole("alert")).toBeNull();
      expect(loadSteps).toHaveBeenCalledTimes(2);
    });

    it("also has what the human was asked, and what they decided", async () => {
      const asks = run("r2", { participantId: "claude", status: "waiting" });
      const request = { runId: "r2", participantId: "claude" };
      const change = openThread({
        runs: [first, asks],
        approvals: [approval(request)],
      });
      await userEvent.click(lineOf("claude"));
      expect(panel()).toHaveTextContent("Waiting for you: Run this command?");
      // There is one place to answer, and that is the conversation.
      expect(inPanel().queryByRole("button", { name: "Approve" })).toBeNull();
      expect(screen.getByRole("button", { name: "Approve" })).toBeVisible();

      const allowed = approval({
        ...request,
        status: "allowed",
        resolvedBy: "human",
      });
      const over = run("r2", {
        ...asks,
        status: "failed",
        finishedAt: at(8),
        error: { code: "agent_error", message: "No tokens" },
      });
      act(() => change({ runs: [first, over], approvals: [allowed] }));
      expect(panel()).toHaveTextContent("You allowed: Run this command?");
      expect(panel()).toHaveTextContent("No tokens");
      expect(document.querySelector(".work-main")).toHaveTextContent(
        "No tokens",
      );
      expect(screen.getByRole("button", { name: "Requests" })).toBeVisible();
    });

    it("covers a small screen only when the human wants that", async () => {
      vi.stubGlobal("innerWidth", 390);
      localStorage.setItem("porta:work", "open");
      openThread({ runs: [first] });
      expect(screen.queryByRole("dialog")).toBeNull();
      await userEvent.click(buttonIn("m2", "1 step")!);
      const drawer = screen.getByRole("dialog", { name: "Work" });
      expect(await within(drawer).findByText("make")).toBeVisible();
      await click("Close work");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });
  });

  it("shows which agent has not seen a message, and shares it", async () => {
    openThread();
    const question = within(document.getElementById("m1")!);
    await userEvent.click(
      question.getByRole("button", { name: "Share with claude" }),
    );
    expect(threadsApi.share).toHaveBeenCalledWith("th_1", "claude", ["m1"]);
    expect(question.queryByText("Share with codex")).toBeNull();
  });

  it("says when Porta cannot be reached", async () => {
    const lost = new TypeError("Failed to fetch");
    vi.mocked(threadsApi.share).mockRejectedValueOnce(lost);
    openThread();
    await userEvent.click(buttonIn("m1", "Share with claude")!);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Porta cannot be reached.",
    );
  });

  it("leads to Antigravity's own chat when it is busy there", () => {
    const antigravity = agent("agy", {
      agent: {
        environmentId: "local",
        adapterId: "antigravity",
        nativeSessionId: "c1",
        access: "ask",
      },
    });
    openThread({
      thread: { ...snapshot().thread, participants: [human, antigravity] },
      messages: [message("m1", 5, { to: ["agy"], audience: ["agy"] })],
      runs: [
        run("r1", {
          participantId: "agy",
          status: "queued",
          hint: "It is still working.",
        }),
      ],
    });
    expect(
      screen.getByRole("link", { name: "Open its own chat" }),
    ).toHaveAttribute("href", "/porta/c1");
  });

  it("stops every agent that is at work", async () => {
    openThread({
      runs: [
        run("r1"),
        run("r2", { participantId: "claude", status: "queued" }),
        run("r3", { status: "completed" }),
      ],
    });
    await userEvent.click(screen.getByTitle("Stop generation"));
    expect(vi.mocked(threadsApi.cancelRun).mock.calls).toEqual([
      ["th_1", "r1"],
      ["th_1", "r2"],
    ]);
  });
});
