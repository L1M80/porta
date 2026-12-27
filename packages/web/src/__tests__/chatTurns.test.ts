import { describe, expect, it } from "vitest";
import type { TranscriptItem } from "../contract";
import { beginsTurn, lastTurn, pinnedPlan } from "../transforms/chatTurns";
import { itemsToMessages } from "../transforms/itemsToMessages";

const user = (text: string): TranscriptItem => ({ kind: "user_message", text });
const agent = (text: string): TranscriptItem => ({
  kind: "agent_message",
  text,
});
const command: TranscriptItem = { kind: "command", command: "ls" };
const plan = (text: string): TranscriptItem => ({
  kind: "agent_message",
  text: "",
  reasoning: text,
  plan: text,
});
const chat = (...items: TranscriptItem[]) => itemsToMessages(items, 0);

describe("a turn of the agent", () => {
  it("begins with whatever the agent does first after the human", () => {
    const entries = chat(
      command, // The page begins in the middle of a turn.
      agent("a1"),
      user("q2"),
      user("q3"),
      plan("p3"),
      agent("a3"),
    );

    expect(entries.map((_, index) => beginsTurn(entries, index))).toEqual([
      true,
      false,
      false,
      false,
      true,
      false,
    ]);
  });

  it.each([
    [[command, agent("a1")], 0],
    [[user("q1"), command, user("q2"), command], 3],
    [[user("q1"), command, user("q2")], 3],
    [[], 0],
  ])("is the last one after the last question: %#", (items, index) => {
    expect(lastTurn(chat(...items))).toBe(index);
  });
});

describe("pinnedPlan", () => {
  it("stands right above the next thing that the agent says", () => {
    const entries = chat(
      user("q1"),
      plan("p1"),
      agent("a1"),
      user("q2"),
      agent("First."),
      plan("old"),
      command,
      plan("new"),
      command,
      agent("Second."),
      agent("Third."),
    );
    const { step, above } = pinnedPlan(entries)!;

    expect(step.item.plan).toBe("new");
    expect(above).toMatchObject({ content: "Second." });
  });

  it("stands above the text that came with it", () => {
    const both = { ...plan("p1"), text: "Done." } as TranscriptItem;
    const { step, above } = pinnedPlan(chat(both))!;

    expect(step.item.plan).toBe("p1");
    expect(above).toMatchObject({ role: "assistant", content: "Done." });
  });

  it("stands above an error that has ended the turn", () => {
    const entries = chat(plan("p1"), command, { kind: "error", message: "No" });

    expect(pinnedPlan(entries)?.above).toBe(entries.at(-1));
  });

  it("stands at the end while there is nothing below it", () => {
    const { step, above } = pinnedPlan(chat(plan("p1"), command))!;

    expect(step.item.plan).toBe("p1");
    expect(above).toBeUndefined();
  });

  it("is over with the next question", () => {
    expect(pinnedPlan(chat(plan("p1"), user("q2"), command))).toBeUndefined();
  });

  it("leaves thoughts that are no plan where they are", () => {
    const thoughts = { ...agent(""), reasoning: "Hm" } as TranscriptItem;

    expect(pinnedPlan(chat(thoughts))).toBeUndefined();
  });
});
