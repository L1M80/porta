import { describe, expect, it } from "vitest";
import type { ApprovalRequest, TranscriptItem } from "../contract";
import {
  isForHuman,
  openRequest,
  toTurns,
  turnAt,
} from "../transforms/chatTurns";
import { itemsToMessages } from "../transforms/itemsToMessages";
import type { CardItem } from "../types";

const user = (text: string): TranscriptItem => ({ kind: "user_message", text });
const agent = (text: string, reasoning?: string): TranscriptItem => ({
  kind: "agent_message",
  text,
  reasoning,
});
const ran: TranscriptItem = { kind: "command", command: "ls" };
const read: TranscriptItem = { kind: "tool", category: "read", summary: "a.ts" };

const turnsOf = (items: TranscriptItem[], offset = 0, hasMore = false) =>
  toTurns(itemsToMessages(items, offset), hasMore);

describe("the turns of a chat", () => {
  it("begin with a message of the human", () => {
    const turns = turnsOf(
      [user("One"), ran, agent("Done."), user("Two"), user("Three"), ran, ran],
      10,
    );
    expect(
      turns.map(({ start, question, entries, steps }) => [
        start,
        question?.content,
        entries.map(({ stepIndex }) => stepIndex),
        steps,
      ]),
    ).toEqual([
      [10, "One", [11, 12], 1],
      [13, "Two", [], 0],
      [14, "Three", [15, 16], 2],
    ]);
  });

  it("count all that is not in the conversation", () => {
    const failed: TranscriptItem = { kind: "error", message: "Overloaded" };
    const steps = (...items: TranscriptItem[]) =>
      turnsOf([user("Go"), ...items])[0].steps;
    expect(steps(agent("Hi"))).toBe(0);
    expect(steps(agent("Hi", "They greet me."))).toBe(1);
    expect(steps(read, read, ran)).toBe(3);
    expect(steps(ran, failed)).toBe(1);
  });

  it("can begin further up than what is loaded", () => {
    const items = [ran, user("Two"), ran];
    const isCut = (...args: Parameters<typeof turnsOf>) =>
      turnsOf(...args).map((turn) => turn.isCut);
    expect(isCut(items, 100, true)).toEqual([true, false]);
    // Here, the agent has begun by itself.
    expect(isCut(items)).toEqual([false, false]);
    expect(isCut(items.slice(1), 101, true)).toEqual([false]);
    expect(isCut([])).toEqual([]);
  });

  it("are still found when more has loaded, and after an undo", () => {
    const items = [user("One"), ran, ran, user("Two"), ran, user("Three")];
    const nameAt = (position: number, from: number, to = items.length) =>
      turnAt(turnsOf(items.slice(from, to), from, from > 0), position)?.question
        ?.content;
    const [cut] = turnsOf(items.slice(2), 2, true);
    expect(cut.question).toBeUndefined();
    expect(nameAt(cut.start, 0)).toBe("One");
    expect(nameAt(3, 2)).toBe("Two");
    expect(nameAt(3, 0)).toBe("Two");
    // The third turn is gone.
    expect(nameAt(5, 0, 5)).toBe("Two");
    // This one is not here any more, or not yet.
    expect(nameAt(0, 2)).toBeUndefined();
  });
});

describe("what a step asks of the human", () => {
  const request: ApprovalRequest = {
    id: "1",
    kind: "command",
    title: "Run it?",
    options: [],
  };
  const command = { kind: "command", command: "ls" } as const;

  it.each<[string, CardItem, boolean, ApprovalRequest | undefined]>([
    ["a request", { kind: "approval", status: "waiting", request }, true, request],
    ["one with an answer", { kind: "approval", status: "done", request }, false, undefined],
    ["a command that waits", { ...command, status: "waiting", approval: request }, true, request],
    ["one that waits elsewhere", { ...command, status: "waiting" }, true, undefined],
    ["one at work", { ...command, status: "running", approval: request }, false, undefined],
    ["an error", { kind: "error", message: "Overloaded" }, true, undefined],
    ["a tool", { kind: "tools", calls: [] }, false, undefined],
  ])("is known of %s", (_, item, isWanted, open) => {
    expect(isForHuman(item)).toBe(isWanted);
    expect(openRequest(item)).toBe(open);
  });
});
