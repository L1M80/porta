import { describe, expect, it } from "vitest";
import type { RunEvent } from "../../adapters/types.js";
import { MAX_FRAME_BYTES } from "../link-protocol.js";
import { RunState } from "../run-state.js";
import { commandApproval } from "./link-lab.js";

/** Six of them are more than a run may add up to, and five are not. */
const large = "x".repeat(0.75 * MAX_FRAME_BYTES);

const activity = (id: string, output = large): RunEvent => ({
  type: "activity",
  id,
  item: { kind: "command", command: "make", output },
});
const request = (id: string, detail = large): RunEvent => ({
  type: "approval",
  request: { ...commandApproval(id), detail },
});

/** Applies them all, and says after how many it was too much. */
function limitOf(events: Iterable<RunEvent>): number | undefined {
  const state = new RunState();
  let count = 0;
  for (const event of events) {
    count += 1;
    state.apply(event);
    if (state.isTooLarge) return count;
  }
  return undefined;
}

function* times(count: number, event: (index: number) => RunEvent) {
  for (let index = 0; index < count; index++) yield event(index);
}

describe("RunState", () => {
  it("has a limit for a draft, however it grows", () => {
    const text = large;
    expect(
      limitOf([
        { type: "draft", offset: 0, text },
        { type: "draft", offset: 0, text: `${text}, again` },
        { type: "draft", offset: text.length, text: "And on" },
        { type: "draft", offset: text.length, text },
      ]),
    ).toBe(4);
  });

  it("has a limit for all that a run does", () => {
    expect(limitOf(times(10, (index) => activity(`c${index}`)))).toBe(6);
    expect(limitOf(times(10, (index) => request(`a${index}`)))).toBe(6);
    const sessions = times(10, (index) => ({
      type: "session",
      nativeSessionId: `${index}${large}`,
    }));
    expect(limitOf(sessions)).toBe(6);
  });

  it("does not count what only takes the place of something else", () => {
    const output = (index: number) => `${large}${index}`;
    expect(
      limitOf(times(10, (index) => activity("c1", output(index)))),
    ).toBeUndefined();
    // A machine that is back repeats all it knows.
    expect(limitOf(times(10, () => activity("c1")))).toBeUndefined();
    expect(limitOf(times(10, () => request("a1")))).toBeUndefined();
  });

  it("counts a request each time that it is opened again", () => {
    const again = times(20, (index) =>
      index % 2 === 0
        ? request("a1")
        : { type: "approval_closed", approvalId: "a1" },
    );
    expect(limitOf(again)).toBe(11);
  });

  it("leaves enough room for a very long run", () => {
    // As much as an adapter shows of one command, for a day without a break.
    const output = "x".repeat(20_000);
    const work = times(3_000, (index) => activity(`c${index}`, output));
    expect(limitOf(work)).toBeUndefined();
  });

  it("does not take in small events without end", () => {
    const small = times(200_000, (index) => activity(`c${index}`, ""));
    expect(limitOf(small)).toBeDefined();
  });
});
