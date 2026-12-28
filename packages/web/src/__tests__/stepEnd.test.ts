import { describe, expect, it } from "vitest";
import { endOf, endOfCommand, endOfSubagent } from "../transforms/stepEnd";

describe("how far a step is", () => {
  it.each([
    ["failed", "Failed"],
    ["canceled", "Canceled"],
    ["interrupted", "Interrupted"],
    ["invalid", "Invalid"],
  ] as const)("is said on every card when it was %s", (status, word) => {
    const end = { color: "cmd-fail", word };
    expect(endOf(status)).toEqual(end);
    expect(endOfCommand({ status })).toEqual(end);
    expect(endOfSubagent(status)).toEqual(end);
  });

  it.each([undefined, "running", "done"] as const)(
    "is nothing to talk about while it is %s",
    (status) => {
      expect(endOf(status)).toEqual({});
      expect(endOfCommand({ status })).toEqual({});
    },
  );

  it("shows in the color of a command that has ended or waits", () => {
    expect(endOfCommand({ status: "done", exitCode: 0 })).toEqual({
      color: "cmd-ok",
    });
    expect(endOfCommand({ status: "done", exitCode: 2 })).toEqual({
      color: "cmd-fail",
    });
    expect(endOfCommand({ status: "waiting" })).toEqual({ color: "cmd-wait" });
  });

  it.each([
    ["generating", "Generating"],
    ["queued", "Queued"],
    ["pending", "Pending"],
    ["running", "Running"],
    ["waiting", "Waiting"],
  ] as const)("is said about a subagent that is %s", (status, word) => {
    expect(endOfSubagent(status)).toEqual({ color: "cmd-wait", word });
  });

  it("says that a subagent is done, unless nobody knows", () => {
    expect(endOfSubagent("done")).toEqual({ color: "cmd-ok", word: "Done" });
    expect(endOfSubagent()).toEqual({});
  });
});
