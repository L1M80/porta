import { describe, expect, it } from "vitest";
import { answerOf, promptOf } from "../messages.js";
import type { ThreadItem } from "../protocol.js";

const message = (text: string, phase: string | null = null) =>
  ({ type: "agentMessage", id: text, text, phase }) as ThreadItem;
const plan: ThreadItem = { type: "plan", id: "p1", text: "1. Read\n2. Write" };

it("leaves out of a prompt what the IDE extension puts in front", () => {
  const text =
    "# Context from my IDE setup:\n\n## Active file: a.ts\n\n## My request for Codex:\nFix it\n";
  const prompt = { type: "userMessage", id: "u1", clientId: null };
  expect(
    promptOf([{ ...prompt, content: [{ type: "text", text }] } as ThreadItem]),
  ).toBe("Fix it\n");
});

describe("the answer", () => {
  it("accepts legacy unphased answers but no intermediate phase as a decision", () => {
    const items = [message("Done."), message("Draft.", "partial_answer")];
    expect(answerOf(items, true, true)).toBe("Done.");
    expect(answerOf(items, true)).toBe("Draft.");
  });

  it.each([
    ["is the last message", [message("One."), message("Two.")], "Two."],
    [
      "is no comment when there is more",
      [message("Done.", "final_answer"), message("Bye.", "commentary")],
      "Done.",
    ],
    [
      "includes a plan",
      [message("Here it is."), plan],
      "Here it is.\n\n1. Read\n2. Write",
    ],
    ["can be a plan alone", [plan], "1. Read\n2. Write"],
  ])("%s", (_, items, text) => {
    expect(answerOf(items, true)).toBe(text);
    expect(answerOf(items, false)).toBe(text);
  });

  it("can be a comment, once it is clear that nothing follows", () => {
    const items = [message("I look at it.", "commentary")];
    expect(answerOf(items, false)).toBe("");
    expect(answerOf(items, true)).toBe("I look at it.");
  });
});
