import { describe, expect, it } from "vitest";
import type { ItemStatus, SubagentItem } from "../contract";
import { wordOf } from "../transforms/stepWord";

const edit = (status?: ItemStatus) =>
  ({ kind: "file_change", description: "", status }) as const;
const command = (status: ItemStatus, exitCode?: number) =>
  ({ kind: "command", command: "make", status, exitCode }) as const;
const subagent = (status?: ItemStatus): SubagentItem => ({
  kind: "subagent",
  action: "invoke",
  title: "Review",
  agents: [],
  status,
});

describe("wordOf", () => {
  it.each([
    ["failed", "Failed"],
    ["canceled", "Canceled"],
    ["interrupted", "Interrupted"],
    ["invalid", "Invalid"],
  ] as const)("says it in every card when a step was %s", (status, text) => {
    const word = { text, tone: "failed" };
    expect(wordOf(edit(status))).toEqual(word);
    expect(wordOf(command(status))).toEqual(word);
    expect(wordOf(subagent(status))).toEqual(word);
  });

  it.each([undefined, "running", "done"] as const)(
    "has nothing to say about an edit that is %s",
    (status) => {
      expect(wordOf(edit(status))).toBeUndefined();
    },
  );

  it("names the exit code of a command that failed", () => {
    const word = { text: "Exit code 2", tone: "failed" };
    expect(wordOf(command("done", 2))).toEqual(word);
    expect(wordOf(command("failed", 2))).toEqual(word);
    expect(wordOf(command("done", 0))).toBeUndefined();
    // Whoever stops a command gets a code as well, but knows better.
    expect(wordOf(command("canceled", 130))?.text).toBe("Canceled");
  });

  it.each([
    ["pending", "Queued"],
    ["running", "Running"],
    ["waiting", "Waiting"],
  ] as const)(
    "says how far a step is that can take long: %s",
    (status, text) => {
      expect(wordOf(subagent(status))).toEqual({ text });
      expect(wordOf(command(status))).toEqual({ text });
    },
  );

  it("says that a subagent is done, unless nobody knows", () => {
    expect(wordOf(subagent("done"))).toEqual({ text: "Done" });
    expect(wordOf(subagent())).toBeUndefined();
  });
});
