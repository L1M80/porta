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

const show = (
  discussion?: Discussion,
  isWorking = false,
  more: Partial<ComponentProps<typeof DiscussionBar>> = {},
) =>
  render(
    <DiscussionBar
      threadId="th_1"
      discussion={discussion}
      isWorking={isWorking}
      hasNumbers={false}
      listeners={[]}
      withoutLevels={[]}
      hasAntigravity={false}
      {...more}
    />,
  );
const bar = () => screen.getByRole("region", { name: "Discussion" });
const click = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

beforeEach(() => vi.resetAllMocks());

describe("DiscussionBar", () => {
  it("starts with the limits the human sets", async () => {
    show();
    expect(bar()).toHaveTextContent("Agents answer only when you ask them.");
    await click("Let them discuss");
    await userEvent.clear(screen.getByLabelText("Turns"));
    await userEvent.type(screen.getByLabelText("Turns"), "4");
    await userEvent.type(screen.getByLabelText("Token budget"), "20000");
    await click("Start");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", {
      action: "start",
      maxTurns: 4,
      tokenBudget: 20_000,
    });
  });

  it("offers the way back first, and the main button last", async () => {
    show();
    await click("Let them discuss");
    const buttons = within(bar()).getAllByRole("button");
    expect(buttons.map(({ textContent }) => textContent)).toEqual([
      "Cancel",
      "Start",
    ]);
    await click("Cancel");
    expect(screen.getByRole("button")).toHaveTextContent("Let them discuss");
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
    await userEvent.clear(screen.getByLabelText("Turns per message"));
    await userEvent.type(screen.getByLabelText("Turns per message"), "8");
    const least = screen.getByLabelText("Least number to speak");
    expect(least).toHaveValue(0.3);
    await userEvent.clear(least);
    await userEvent.type(least, "0.1");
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
      hasNumbers: true,
    });
    expect(bar()).toHaveTextContent(
      `Nobody speaks, because all numbers are below ${least}.`,
    );
  });

  it("names the agents that ask only when their own settings say so", async () => {
    const { unmount } = show();
    await click("Let them discuss");
    expect(bar()).toHaveTextContent("agents ask you before they change files");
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
    const buttons = within(bar()).getAllByRole("button");
    expect(buttons.map(({ textContent }) => textContent)).toEqual(["Turn off"]);
    await click("Turn off");
    expect(threadsApi.discuss).toHaveBeenCalledWith("th_1", { action: "stop" });
  });
});
