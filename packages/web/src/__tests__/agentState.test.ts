import { describe, expect, it } from "vitest";
import type {
  CommandItem,
  Run,
  ThreadSnapshot,
  TranscriptItem,
} from "../contract";
import { at, message, run, snapshot } from "../test/threads";
import { needsDots, stateOfRun, stateOfWork } from "../transforms/agentState";
import { fromSnapshot } from "../transforms/threadState";

const user: TranscriptItem = { kind: "user_message", text: "Speed it up" };
const said: TranscriptItem = { kind: "agent_message", text: "I will look." };
const command = (status: TranscriptItem["status"]): CommandItem => ({
  kind: "command",
  command: "pnpm test",
  status,
});
const read = (status: TranscriptItem["status"]): TranscriptItem => ({
  kind: "tool",
  category: "read",
  summary: "store.ts",
  status,
});

describe("what an agent at work does", () => {
  it("comes with dots where nothing else shows that it is busy", () => {
    const hasDots = (step: TranscriptItem) => needsDots(stateOfWork([step]));
    expect(hasDots(command("running"))).toBe(true);
    expect(hasDots({ ...said, status: "generating" })).toBe(false);
    expect(hasDots(command("waiting"))).toBe(false);
  });

  it.each<[string, TranscriptItem]>([
    ["Running a command…", command("running")],
    ["Reading…", read("pending")],
    [
      "Searching the web…",
      { kind: "tool", category: "web", summary: "vite", status: "running" },
    ],
    [
      "Editing…",
      { kind: "file_change", description: "a.ts", status: "generating" },
    ],
    ["Writing…", { ...said, status: "generating" }],
    ["Thinking…", { kind: "agent_message", text: "", status: "generating" }],
    ["Needs your answer", command("waiting")],
  ])("says %s", (state, step) => {
    expect(stateOfWork([user, step])).toBe(state);
  });

  it("goes by the newest step that is under way", () => {
    const steps = [user, command("running"), read("running")];
    expect(stateOfWork(steps)).toBe("Reading…");
    expect(stateOfWork([...steps, read("done")])).toBe("Reading…");
  });

  it("says that the human is needed, whatever else goes on", () => {
    const steps = [user, command("waiting"), read("running")];
    expect(stateOfWork(steps)).toBe("Needs your answer");
  });

  it("thinks between two steps, and before the first one", () => {
    expect(stateOfWork([])).toBe("Thinking…");
    expect(stateOfWork([user, command("done")])).toBe("Thinking…");
  });

  it("does what the caller says as long as nothing has followed on a text", () => {
    const stateAfter = (...steps: TranscriptItem[]) =>
      stateOfWork([user, command("running"), said, ...steps], "Writing…");
    expect(stateAfter()).toBe("Writing…");
    expect(stateAfter({ kind: "hidden" })).toBe("Writing…");
    expect(stateAfter(command("running"))).toBe("Running a command…");
    expect(stateAfter(command("done"))).toBe("Thinking…");
  });

  it("does not go back to an earlier turn, or to what runs in the background", () => {
    expect(stateOfWork([command("waiting"), user])).toBe("Thinking…");
    expect(stateOfWork([user, command("running"), said])).toBe("Thinking…");
  });
});

describe("what an agent does in a thread", () => {
  const stateOf = (
    more: Partial<Run>,
    thread: Partial<ThreadSnapshot> = {},
  ) => {
    const turn = run("r1", more);
    return stateOfRun(
      fromSnapshot(snapshot({ ...thread, runs: [turn] })),
      turn,
    );
  };

  it.each<[string, Partial<Run>]>([
    ["Thinking…", {}],
    ["Starting…", { status: "queued" }],
    ["Waiting…", { status: "queued", hint: "Codex is at work elsewhere." }],
    ["Thinking…", { hint: "Codex answers there.", nativeTurnId: "t1" }],
    ["Needs your answer", { status: "waiting" }],
    ["Stopping…", { status: "waiting", stopRequestedAt: at(3) }],
  ])("says %s for %j", (state, more) => {
    expect(stateOf(more)).toBe(state);
  });

  it("does not promise a start while the agent has another message", () => {
    const next = run("r2", { status: "queued" });
    const stateBehind = (...runs: Run[]) =>
      stateOfRun(fromSnapshot(snapshot({ runs: [...runs, next] })), next);
    expect(stateBehind(run("r1"))).toBe("Waiting…");
    expect(stateBehind(run("r1", { status: "completed" }))).toBe("Starting…");
    expect(stateBehind(run("r1", { participantId: "claude" }))).toBe(
      "Starting…",
    );
  });

  it("goes by what the thread shows of its turn", () => {
    const activity = [{ id: "1", runId: "r1", item: command("running") }];
    expect(stateOf({}, { activity })).toBe("Running a command…");
    const drafts = [{ runId: "r1", text: "It is" }];
    expect(stateOf({}, { activity, drafts })).toBe("Writing…");
  });

  it("tells that it only reads along", () => {
    const messages = [message("m1", 5, { authorId: "claude" })];
    const more = { optional: true, automatic: true, messageIds: ["m1"] };
    expect(stateOf(more, { messages })).toBe("Reading along…");
  });
});
