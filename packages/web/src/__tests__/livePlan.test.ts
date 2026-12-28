import { describe, expect, it } from "vitest";
import type { TranscriptItem } from "../contract";
import { itemsToMessages } from "../transforms/itemsToMessages";
import { newestPlan, saidAfter } from "../transforms/livePlan";

const user = (text: string): TranscriptItem => ({ kind: "user_message", text });
const agent = (text: string, reasoning?: string): TranscriptItem => ({
  kind: "agent_message",
  text,
  reasoning,
});
const command: TranscriptItem = { kind: "command", command: "ls" };

/** The plan that the agent follows, and what stands right below it. */
const follow = (...items: TranscriptItem[]) => {
  const entries = itemsToMessages(items, 0);
  const plan = newestPlan(entries);
  const said = plan && saidAfter(entries, plan);
  return [
    plan?.thoughts?.text,
    said?.role === "assistant" ? said.content : undefined,
  ];
};

describe("the plan that an agent follows", () => {
  it("is the newest one, and stands above what the agent says next", () => {
    expect(
      follow(
        user("q1"),
        agent("a1", "p1"),
        user("q2"),
        agent("First.", "old"),
        command,
        agent("", "new"),
        command,
        agent("Second."),
        agent("Third."),
      ),
    ).toEqual(["new", "Second."]);
  });

  it("stands above the text that came with it", () => {
    expect(follow(agent("Done.", "p1"))).toEqual(["p1", "Done."]);
  });

  it("stands at the end while the agent has said nothing yet", () => {
    expect(follow(agent("", "p1"), command)).toEqual(["p1", undefined]);
  });

  it("is over with the next question", () => {
    expect(follow(agent("", "p1"), user("q2"), command)[0]).toBeUndefined();
  });
});
