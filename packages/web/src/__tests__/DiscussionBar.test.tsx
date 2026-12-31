import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { DiscussionBar } from "../components/thread/DiscussionBar";
import type { Discussion } from "../contract";
import { at } from "../test/threads";

vi.mock("../api/threads");

const active: Discussion = {
  id: "d1",
  status: "active",
  startedAt: at(0),
  maxTurns: 6,
  turnsUsed: 2,
  tokensUsed: 0,
  waiting: [],
};

type More = Partial<ComponentProps<typeof DiscussionBar>>;
const barWith = (discussion?: Discussion, isWorking = false, more?: More) => (
  <DiscussionBar
    threadId="th_1"
    discussion={discussion}
    isWorking={isWorking}
    belowMinimum={false}
    listeners={[]}
    withoutLevels={[]}
    autoReviewers={[]}
    hasAntigravity={false}
    {...more}
  />
);
const show = (...what: Parameters<typeof barWith>) => render(barWith(...what));
const bar = () => screen.getByRole("region", { name: "Discussion" });
const buttons = () =>
  within(bar())
    .getAllByRole("button")
    .map((button) => button.ariaLabel ?? button.textContent);
const fill = async (label: string, value: string) => {
  await userEvent.clear(screen.getByLabelText(label));
  await userEvent.type(screen.getByLabelText(label), value);
};
const click = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

beforeEach(() => vi.resetAllMocks());

describe("DiscussionBar", () => {
  it("starts with the limits the human sets", async () => {
    show();
    expect(bar()).toHaveTextContent("Agents answer only when you ask them.");
    await click("Let them discuss");
    await fill("Turns", "4");
    await fill("Token budget", "20000");
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "start",
      maxTurns: 4,
      tokenBudget: 20_000,
    });
  });

  it("runs for eight hours without a turn cap", async () => {
    show();
    await click("Let them discuss");
    await userEvent.click(screen.getByRole("radio", { name: "By time" }));
    expect(screen.getByLabelText("Hours")).toHaveValue(8);
    expect(screen.queryByLabelText("Turns")).toBeNull();
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "start",
      durationMinutes: 480,
    });
  });

  it("does not require an arbitrary turn limit or deadline to pursue a goal", async () => {
    show();
    await click("Let them discuss");
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Work toward a goal" }),
    );
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
    await fill("Goal", "Fix the test");
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "start",
      goal: "Fix the test",
    });
  });

  it("combines open discussion and a goal with independent limits", async () => {
    show();
    await click("Let them discuss");
    await userEvent.click(
      screen.getByRole("radio", { name: "also join in by themselves" }),
    );
    await userEvent.click(screen.getByRole("radio", { name: "By time" }));
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Work toward a goal" }),
    );
    expect(screen.getByLabelText("Hours (optional)")).toHaveValue(8);
    await fill("Goal", "Ship the fix");
    await fill("Turns (optional)", "32");
    await fill("Least number to speak", "0.1");
    await fill("Token budget", "10000");
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "start",
      open: true,
      goal: "Ship the fix",
      maxTurns: 32,
      durationMinutes: 480,
      tokenBudget: 10000,
      minConfidence: 0.1,
    });
  });

  it("can change how the agents take turns without dropping the goal or resetting limits", async () => {
    show({ ...active, open: true, goal: "Ship the fix", durationMinutes: 480 });
    await click("Change the settings");
    expect(
      screen.getByRole("checkbox", { name: "Work toward a goal" }),
    ).toBeChecked();
    await userEvent.click(
      screen.getByRole("radio", { name: "take turns in order" }),
    );
    expect(screen.queryByLabelText("Least number to speak")).toBeNull();
    await click("Save");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "change",
      roundRobin: true,
      goal: "Ship the fix",
      maxTurns: 6,
      durationMinutes: 480,
    });
  });

  it("can rotate with no goal", async () => {
    show();
    await click("Let them discuss");
    await userEvent.click(
      screen.getByRole("radio", { name: "take turns in order" }),
    );
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "start",
      roundRobin: true,
      maxTurns: 6,
    });
  });

  it("distinguishes checking from verified and expiring", () => {
    const checking = {
      ...active,
      maxTurns: undefined,
      goal: "Finish",
      goalState: { team: ["a", "b"], checking: true },
      endsAt: at(42),
    };
    const { rerender } = show(checking);
    expect(bar()).toHaveTextContent("Checking the result. Until");
    expect(bar()).not.toHaveTextContent("undefined");
    rerender(
      barWith({ ...checking, status: "ended", endReason: "time_limit" }),
    );
    expect(bar()).toHaveTextContent("Time is up.");
    rerender(
      barWith({ ...checking, status: "ended", endReason: "goal_verified" }),
    );
    expect(bar()).toHaveTextContent("Goal verified by a second agent");
  });

  it("offers the way back first, and the main button last", async () => {
    show();
    await click("Let them discuss");
    expect(buttons()).toEqual(["Cancel", "Start"]);
    await click("Cancel");
    expect(buttons()).toEqual(["Let them discuss"]);
    expect(threadsApi.discuss).not.toHaveBeenCalled();
  });

  it("lets agents join in by themselves when the human wants that", async () => {
    show();
    await click("Let them discuss");
    expect(bar()).not.toHaveTextContent("how much they want to speak");
    await userEvent.click(
      screen.getByRole("radio", { name: "also join in by themselves" }),
    );
    expect(bar()).toHaveTextContent("how much they want to speak");
    await fill("Turns per message", "8");
    expect(screen.getByLabelText("Least number to speak")).toHaveValue(0.3);
    await fill("Least number to speak", "0.1");
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "start",
      open: true,
      maxTurns: 8,
      minConfidence: 0.1,
    });
  });

  it("begins with what the human chose the last time", async () => {
    show({
      ...active,
      status: "ended",
      open: true,
      maxTurns: 9,
      tokenBudget: 5_000,
      minConfidence: 0.15,
    });
    await click("Let them discuss");
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "start",
      open: true,
      maxTurns: 9,
      tokenBudget: 5_000,
      minConfidence: 0.15,
    });
  });

  it.each([
    [undefined, "0.3"],
    [0.55, "0.55"],
  ])("says that no number is high enough: %s", (minConfidence, least) => {
    show({ ...active, open: true, minConfidence }, false, {
      belowMinimum: true,
    });
    expect(bar()).toHaveTextContent(
      `Nobody speaks, because all numbers are below ${least}.`,
    );
  });

  it("shows who uses automatic review when changing a discussion", async () => {
    show(active, false, { autoReviewers: ["Claude Code", "Codex"] });
    await click("Change the settings");
    expect(bar()).toHaveTextContent("Automatic review: Claude Code and Codex.");
  });

  it("names the agents that ask only when their own settings say so", async () => {
    const { unmount } = show();
    await click("Let them discuss");
    expect(bar()).toHaveTextContent(/Choose Auto in Participants and settings/);
    expect(bar()).toHaveTextContent("Full access requires separate permission");
    expect(bar()).not.toHaveTextContent("Automatic review:");
    expect(bar()).not.toHaveTextContent("only goes by its own settings");
    unmount();
    show(undefined, false, { withoutLevels: ["Antigravity"] });
    await click("Let them discuss");
    expect(bar()).toHaveTextContent(
      "Antigravity only goes by its own settings, so it may change files without asking you.",
    );
  });

  it.each([
    ["an agent works", active, true, "The agents answer each other."],
    [
      "nobody has a question",
      active,
      false,
      "No agent has a question to answer.",
    ],
    [
      "all of them can join in and one works",
      { ...active, open: true },
      true,
      "The agents talk to each other. 2 of 6 turns",
    ],
    [
      "none of them has anything to add",
      { ...active, open: true },
      false,
      "No agent has anything to add.",
    ],
    [
      "they have to wait for the human",
      { ...active, open: true, turnsUsed: 6 },
      false,
      "All 6 turns are used. Write a message to go on.",
    ],
    [
      "the budget for a message is used up",
      { ...active, open: true, tokensUsed: 9_000, tokenBudget: 8_000 },
      false,
      "The budget is used up. Write a message to go on.",
    ],
    [
      "Porta paused it",
      { ...active, status: "paused", note: "Codex did not finish." },
      false,
      "Paused. Codex did not finish.",
    ],
    [
      "it used all turns",
      { ...active, status: "ended", endReason: "turn_limit", turnsUsed: 6 },
      false,
      "The discussion used all 6 turns.",
    ],
    [
      "the human removed the others",
      { ...active, status: "ended", endReason: "too_few_agents" },
      false,
      "The discussion ended because only one agent was left.",
    ],
    [
      "it ended for a reason that only a newer server knows",
      { ...active, status: "ended", endReason: "new" as "stopped" },
      false,
      "The discussion ended after 2 turns.",
    ],
  ] satisfies [string, Discussion, boolean, string][])(
    "says so when %s",
    (_, discussion, isWorking, text) => {
      show(discussion, isWorking);
      expect(bar()).toHaveTextContent(text);
    },
  );

  it.each([
    [["Codex"], "Codex is reading along. 2 of 6 turns"],
    [["Codex", "Claude Code"], "Codex and Claude Code are reading along."],
  ])("names %j, who read along and may stay silent", (listeners, text) => {
    show({ ...active, open: true }, true, { listeners });
    expect(bar()).toHaveTextContent(text);
  });

  it.each([
    ["Codex spoke to Claude Code.", undefined],
    [
      "The discussion used all 6 turns. Codex spoke to Claude Code.",
      { ...active, status: "ended", endReason: "turn_limit", turnsUsed: 6 },
    ],
  ] satisfies [string, Discussion | undefined][])(
    'says "%s" when a question is left over',
    (text, discussion) => {
      const openQuestion = { from: "Codex", to: "Claude Code" };
      show(discussion, false, { openQuestion });
      expect(bar()).toHaveTextContent(`${text}Let them discuss`);
    },
  );

  it("pauses, resumes and stops", async () => {
    const { unmount } = show(active, true);
    await click("Pause");
    await click("Stop");
    unmount();
    show({ ...active, status: "paused" });
    await click("Resume");
    expect(vi.mocked(threadsApi.discuss).mock.calls).toEqual([
      ["th_1", { action: "pause" }],
      ["th_1", { action: "stop" }],
      ["th_1", { action: "resume" }],
    ]);
  });

  it("only offers to turn it off while nobody works", async () => {
    show({ ...active, open: true });
    expect(buttons()).toEqual(["Change the settings", "Turn off"]);
    await click("Turn off");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", { action: "stop" });
  });

  it("edits the live policy separately from resuming previous work", async () => {
    show({
      ...active,
      open: true,
      goal: "Earlier goal",
      restart: { through: 20, waiting: [], goal: true },
    });
    expect(bar()).toHaveTextContent("Discussion on. Previous work on hold.");
    expect(bar()).not.toHaveTextContent("Checking the result.");
    await click("Change the settings");
    await fill("Turns (optional)", "12");
    await click("Save");
    expect(threadsApi.discuss).toHaveBeenCalledTimes(1);
    expect(threadsApi.discuss).toHaveBeenCalledWith(
      "th_1",
      expect.objectContaining({
        action: "change",
        goal: "Earlier goal",
        maxTurns: 12,
      }),
    );
    await click("Resume previous");
    expect(threadsApi.discuss).toHaveBeenLastCalledWith("th_1", {
      action: "resumePrevious",
    });
  });

  it("can turn a paused policy on for new messages without a resume request", async () => {
    show({ ...active, status: "paused", goal: "Old work" });
    await click("New messages only");
    expect(threadsApi.discuss).toHaveBeenCalledExactlyOnceWith("th_1", {
      action: "newMessages",
    });
  });
});

describe("the settings of a discussion that goes on", () => {
  const settings = {
    open: true,
    maxTurns: 6,
    tokenBudget: 50_000,
    minConfidence: 0.2,
  };

  it.each([
    ["an agent works", active, true, ["Pause", "Stop"]],
    ["nobody works", active, false, ["Turn off"]],
    [
      "it is paused",
      { ...active, status: "paused" },
      false,
      ["New messages only", "Resume", "Turn off"],
    ],
  ] satisfies [string, Discussion, boolean, string[]][])(
    "can be changed while %s",
    async (_when, discussion, isWorking, others) => {
      show({ ...discussion, ...settings }, isWorking);
      expect(buttons()).toEqual(["Change the settings", ...others]);
      await click("Change the settings");
      expect(buttons()).toEqual(["Cancel", "Save"]);
      await fill("Turns per message", "12");
      await fill("Least number to speak", "0.05");
      await click("Save");
      expect(vi.mocked(threadsApi.discuss).mock.calls).toEqual([
        [
          "th_1",
          {
            ...settings,
            action: "change",
            maxTurns: 12,
            minConfidence: 0.05,
          },
        ],
      ]);
      // The bar says again how it goes.
      expect(buttons()).toEqual(["Change the settings", ...others]);
    },
  );

  it("can lose their limit, and the way in which the agents talk", async () => {
    show({ ...active, ...settings });
    await click("Change the settings");
    await userEvent.clear(screen.getByLabelText("Token budget"));
    await userEvent.click(
      screen.getByRole("radio", {
        name: "answer when another agent speaks to them",
      }),
    );
    await click("Save");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "change",
      maxTurns: 6,
    });
  });

  it("begin with what another device has set, and end with what is typed", async () => {
    const { rerender } = show(active);
    rerender(barWith({ ...active, maxTurns: 9 }));
    await click("Change the settings");
    expect(screen.getByLabelText("Turns")).toHaveValue(9);
    await fill("Turns", "20");
    rerender(barWith({ ...active, maxTurns: 9, turnsUsed: 3 }, true));
    expect(screen.getByLabelText("Turns")).toHaveValue(20);
    await click("Cancel");
    await click("Change the settings");
    expect(screen.getByLabelText("Turns")).toHaveValue(9);
  });

  it("belong to a new discussion once this one is over", async () => {
    const { rerender } = show(active, true);
    await click("Change the settings");
    rerender(
      barWith({ ...active, status: "ended", endReason: "turn_limit" }, false),
    );
    expect(buttons()).toEqual(["Cancel", "Start"]);
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "start",
      maxTurns: 6,
    });
  });

  it("stay on the page with the reason when Porta does not take them", async () => {
    vi.mocked(threadsApi.discuss).mockRejectedValue(
      new Error("No discussion is running."),
    );
    show(active);
    await click("Change the settings");
    await fill("Turns", "7");
    await click("Save");
    expect(bar()).toHaveTextContent("No discussion is running.");
    expect(screen.getByLabelText("Turns")).toHaveValue(7);
  });
});

describe("goals that agents set", () => {
  const WORK = "Work toward a goal";
  const ALLOW = "Let agents set goals";
  const goal = "Ship the fix";
  const goalState = { team: ["codex", "claude"], checking: false };
  const auto: Discussion = {
    ...active,
    goal,
    goalState: {
      ...goalState,
      auto: { runId: "r1", agentId: "codex", requestId: "m1" },
    },
  };
  const box = (name: string) => screen.getByRole("checkbox", { name });
  const toggle = (name: string) => userEvent.click(box(name));

  it("are told apart from those of the human", () => {
    const { rerender } = show(auto);
    expect(screen.getByTitle(goal).textContent).toBe(`Auto goal: ${goal}`);
    rerender(barWith({ ...auto, goalState }));
    expect(screen.getByTitle(goal).textContent).toBe(`Goal: ${goal}`);
  });

  it("are welcome until the human switches them off", async () => {
    const { rerender } = show();
    await click("Let them discuss");
    expect(box(ALLOW)).toBeChecked();
    await toggle(ALLOW);
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenLastCalledWith("th_1", {
      action: "start",
      maxTurns: 6,
      autoGoals: false,
    });

    rerender(barWith({ ...active, autoGoals: false }));
    await click("Change the settings");
    expect(box(ALLOW)).not.toBeChecked();
    await toggle(ALLOW);
    await click("Save");
    expect(threadsApi.discuss).toHaveBeenLastCalledWith("th_1", {
      action: "change",
      maxTurns: 6,
    });
  });

  it("stay switched off while the human sets a goal", async () => {
    show({ ...active, autoGoals: false });
    await click("Change the settings");
    await toggle(WORK);
    expect(screen.queryByRole("checkbox", { name: ALLOW })).toBeNull();
    await fill("Goal", goal);
    await click("Save");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "change",
      goal,
      maxTurns: 6,
      autoGoals: false,
    });
  });

  it("do not override an opt-out awaiting Save", async () => {
    const { rerender } = show(active);
    await click("Change the settings");
    await toggle(ALLOW);
    rerender(barWith(auto));
    expect(box(ALLOW)).not.toBeChecked();
    await click("Save");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "change",
      maxTurns: 6,
      autoGoals: false,
    });
  });

  it("keep up with the team while the human edits the limits", async () => {
    const { rerender } = show(active);
    await click("Change the settings");
    await fill("Turns", "12");
    rerender(barWith(auto));
    expect(screen.getByLabelText("Goal")).toHaveValue(goal);
    rerender(barWith({ ...auto, goal: "Ship and test it" }));
    await click("Save");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "change",
      goal: "Ship and test it",
      maxTurns: 12,
    });
  });

  it("can be edited like any other", async () => {
    const { rerender } = show(auto);
    await click("Change the settings");
    expect(box(WORK)).toBeChecked();
    expect(screen.getByLabelText("Goal")).toHaveValue(goal);
    await fill("Goal", "Ship it today");
    rerender(barWith({ ...auto, goal: "Ship and test it" }));
    await click("Save");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "change",
      goal: "Ship it today",
      maxTurns: 6,
    });
  });

  it.each([
    ["stay as they are when nothing changes", [], { goal }],
    ["stay away once the human removes one", [WORK], { autoGoals: false }],
    ["can follow a removed one if the human says so", [WORK, ALLOW], {}],
    ["are not switched off by a second thought", [WORK, WORK], { goal }],
  ])("%s", async (_, toggled, sent) => {
    show(auto);
    await click("Change the settings");
    for (const name of toggled) await toggle(name);
    await click("Save");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "change",
      maxTurns: 6,
      ...sent,
    });
  });
});
