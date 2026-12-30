import { describe, expect, it } from "vitest";
import type { ThreadSnapshot } from "../contract";
import { approval, at, message, run, snapshot } from "../test/threads";
import { fromSnapshot } from "../transforms/threadState";
import { currentTurn, turnsWithWork } from "../transforms/threadWork";

const stateWith = (more: Partial<ThreadSnapshot>) =>
  fromSnapshot(snapshot(more));
const over = (id: string, minute: number, steps?: number) =>
  run(id, {
    status: "completed",
    createdAt: at(minute),
    finishedAt: at(minute + 1),
    steps,
  });

describe("the turns with work to look at", () => {
  it("are those with steps or requests, the newest first", () => {
    const state = stateWith({
      runs: [
        run("live", { createdAt: at(9) }),
        over("steps", 3, 2),
        over("nothing", 4),
        over("asked", 5),
      ],
      approvals: [approval({ runId: "asked", status: "denied" })],
    });
    const ids = (openId?: string) =>
      turnsWithWork(state, openId).map(({ id }) => id);
    expect(ids()).toEqual(["live", "asked", "steps"]);
    // Whoever has opened it still finds it there.
    expect(ids("nothing")).toEqual(["live", "asked", "nothing", "steps"]);
  });

  it("leave out an agent that only reads along, as the conversation does", () => {
    const offer = {
      participantId: "claude",
      automatic: true,
      optional: true,
      triggerId: "m2",
      createdAt: at(7),
    };
    const talk = {
      messages: [
        message("m1", 5),
        message("m2", 6, { authorId: "codex", audience: ["claude"] }),
      ],
    };
    const reading = stateWith({ ...talk, runs: [run("r2", offer)] });
    expect(turnsWithWork(reading)).toEqual([]);
    expect(currentTurn(reading)).toBeUndefined();

    const writing = stateWith({
      ...talk,
      runs: [run("r2", offer)],
      drafts: [{ runId: "r2", text: "It can be stale." }],
    });
    expect(currentTurn(writing)).toBe("r2");
  });

  it("begin with whoever works, then who is next, then the last one", () => {
    const live = run("live", { createdAt: at(7) });
    const next = run("next", { createdAt: at(8), status: "queued" });
    const asks = run("asks", { createdAt: at(6), status: "waiting" });
    const first = over("first", 1, 2);
    const last = over("last", 3, 1);
    const current = (...runs: ThreadSnapshot["runs"]) =>
      currentTurn(stateWith({ runs }));
    expect(current()).toBeUndefined();
    expect(current(last, first)).toBe("last");
    expect(current(last, next, first)).toBe("next");
    expect(current(next, live, last)).toBe("live");
    expect(current(next, asks, last)).toBe("asks");
    expect(current(over("nothing", 1))).toBeUndefined();
  });
});
