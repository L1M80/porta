/** What becomes of subagents. Codex can tell the same things in another order. */

import { beforeEach, describe, expect, it } from "vitest";
import type { ActivityItem, SubagentItem } from "../../../contract/index.js";
import { RunEmitter } from "../../run-emitter.js";
import type { ThreadItem, Turn } from "../protocol.js";
import { subagentCall, subagentEvent, Subagents } from "../subagents.js";
import { TurnReport } from "../turn-report.js";

type Call = Extract<ThreadItem, { type: "collabAgentToolCall" }>;
type Event = Extract<ThreadItem, { type: "subAgentActivity" }>;

const CHILD = "t2";

let shown: Map<string, SubagentItem>;
let subagents: Subagents;

beforeEach(() => {
  shown = new Map();
  subagents = new Subagents((id, item) => shown.set(id, item));
});

/** Codex tells that a call is over, and how its subagents are. */
function call(tool: string, states: Record<string, string | [string, string]>) {
  const id = `${tool} ${shown.size}`;
  const agentsStates = Object.fromEntries(
    Object.entries(states).map(([child, state]) => {
      const [status, message = null] = [state].flat();
      return [child, { status, message }];
    }),
  );
  const item: Call = {
    type: "collabAgentToolCall",
    id,
    tool,
    status: "completed",
    prompt: tool === "wait" ? null : `The prompt of ${id}`,
    model: null,
    agentsStates,
  };
  shown.set(id, subagents.add(id, subagentCall(item)));
  return id;
}

function event(kind: string, agentPath: string) {
  const id = `${kind} ${shown.size}`;
  const item: Event = {
    type: "subAgentActivity",
    id,
    kind,
    agentPath,
    model: null,
  };
  shown.set(id, subagents.add(id, subagentEvent(item)));
  return id;
}

/** Codex tells about a turn of the subagent. */
function turn(id: string, status: Turn["status"], text?: string) {
  subagents.follow(CHILD, {
    id,
    status,
    items: text
      ? [{ type: "agentMessage", id: "m1", text, phase: "final_answer" }]
      : [],
    error: status === "failed" ? { message: "It broke." } : null,
    startedAt: 1,
    completedAt: status === "inProgress" ? null : 2,
  } as Turn);
}

/** How the subagent is, and what it said, as the call shows it. */
function endOf(callId: string, child = CHILD) {
  const agent = shown.get(callId)!.agents.find(({ id }) => id === child)!;
  const said = agent.details.filter(({ label }) => !isPrompt(label));
  return [agent.status, ...said.map(({ text }) => text)];
}

const isPrompt = (label: string) =>
  label === "Instructions" || label === "Message";

describe("the state of a subagent", () => {
  it.each([
    ["pendingInit", "pending"],
    ["running", "running"],
    ["completed", "done"],
    ["errored", "failed"],
    ["interrupted", "interrupted"],
    // None of these tells how the work went.
    ["shutdown", undefined],
    ["notFound", undefined],
    ["somethingNew", undefined],
  ])("%s is shown as %s", (state, status) => {
    expect(endOf(call("spawnAgent", { [CHILD]: state }))).toEqual([status]);
  });

  it("marks what it said as a result only when it is done", () => {
    const id = call("wait", {
      a: ["completed", "All fine."],
      b: ["errored", "The model is overloaded."],
    });
    expect(shown.get(id)!.agents.map(({ details }) => details)).toEqual([
      [{ label: "Answer", text: "All fine.", isResult: true }],
      [{ label: "Error", text: "The model is overloaded." }],
    ]);
  });

  it("is told apart from the call, which has no subagent before it is over", () => {
    const { agents } = subagentCall({
      type: "collabAgentToolCall",
      id: "i1",
      tool: "spawnAgent",
      status: "inProgress",
      prompt: "Look around",
      model: null,
      agentsStates: {},
    });
    expect(agents).toEqual([
      {
        role: "Subagent",
        typeName: "subagent",
        details: [{ label: "Instructions", text: "Look around" }],
      },
    ]);
  });

  it("follows the events that call it by its name", () => {
    const started = event("started", "/root/review");
    const other = event("started", "/root/docs");
    const completed = event("completed", "/root/review");
    expect(endOf(started, "/root/review")).toEqual(["done"]);
    expect(endOf(completed, "/root/review")).toEqual(["done"]);
    expect(endOf(other, "/root/docs")).toEqual(["running"]);
  });
});

describe("an answer", () => {
  it("uses the receiver ID before status arrives and keeps a fast worker's answer", () => {
    const item: Call = {
      type: "collabAgentToolCall",
      tool: "spawnAgent",
      id: "spawn",
      prompt: "Test",
      model: null,
      status: "inProgress",
      receiverThreadIds: [CHILD, "other"],
      agentsStates: { other: { status: "running", message: null } },
    };
    shown.set(item.id, subagents.add(item.id, subagentCall(item)));
    turn("1", "inProgress");
    turn("1", "completed", "Fast.");
    shown.set(
      item.id,
      subagents.add(item.id, subagentCall({ ...item, status: "completed" })),
    );
    expect(endOf(item.id)).toEqual(["done", "Fast."]);
    expect(endOf(item.id, "other")).toEqual(["running"]);
  });
  it("matches an agent event with a thread even when its display name differs", () => {
    const started = subagentEvent({
      type: "subAgentActivity",
      id: "start",
      kind: "started",
      agentPath: "/root/review",
      agentThreadId: CHILD,
      model: null,
    });
    shown.set("s", subagents.add("s", started));
    turn("1", "inProgress");
    turn("1", "completed", "Found it.");
    expect(endOf("s")).toEqual(["done", "Found it."]);
    expect(shown.get("s")!.agents[0].role).toBe("review");
  });
  it("retains the result if both turn events precede the spawn reply", () => {
    turn("1", "inProgress");
    turn("1", "completed", "Early.");
    expect(endOf(call("spawnAgent", { [CHILD]: "pendingInit" }))).toEqual([
      "done",
      "Early.",
    ]);
  });
  it("never replaces a previous report with a fast follow-up", () => {
    const spawn = call("spawnAgent", { [CHILD]: "running" });
    turn("1", "inProgress");
    turn("1", "completed", "First.");
    turn("2", "inProgress");
    turn("2", "completed", "Second.");
    const next = call("followupTask", { [CHILD]: "running" });
    expect(endOf(spawn)).toEqual(["done", "First."]);
    expect(endOf(next)).toEqual(["done", "Second."]);
  });
  it("matches consecutive turns that both finish before their calls", () => {
    turn("1", "inProgress");
    turn("1", "completed", "First.");
    const spawn = call("spawnAgent", { [CHILD]: "running" });
    turn("2", "inProgress");
    turn("2", "completed", "Second.");
    const message = call("sendInput", { [CHILD]: "running" });
    expect(endOf(spawn)).toEqual(["done", "First."]);
    expect(endOf(message)).toEqual(["done", "Second."]);
  });
  it("keeps following the turn when the call ends without a new status", () => {
    const id = call("sendInput", { [CHILD]: "notFound" });
    turn("1", "inProgress");
    const callEnded = subagentCall({
      id,
      type: "collabAgentToolCall",
      tool: "sendInput",
      prompt: "More",
      status: "completed",
      model: null,
      receiverThreadIds: [CHILD],
      agentsStates: {},
    });
    shown.set(id, subagents.add(id, callEnded));
    expect(endOf(id)).toEqual(["running"]);
    expect(subagents.ownedTurns).toEqual([[CHILD, "1"]]);
  });
  it("is with the call that gave the work, whoever tells it first", () => {
    const spawn = call("spawnAgent", { [CHILD]: "pendingInit" });
    turn("1", "inProgress");
    expect(endOf(spawn)).toEqual(["running"]);
    const wait = call("wait", { [CHILD]: ["completed", "All fine."] });
    turn("1", "completed", "All fine.");
    const close = call("closeAgent", { [CHILD]: ["completed", "All fine."] });

    expect(endOf(spawn)).toEqual(["done", "All fine."]);
    expect(endOf(wait)).toEqual(["done"]);
    expect(endOf(close)).toEqual(["done"]);
  });

  it("is for all that the subagent was told while it was working", () => {
    const spawn = call("spawnAgent", { [CHILD]: "running" });
    turn("1", "inProgress");
    const message = call("sendInput", { [CHILD]: "running" });
    turn("1", "completed", "Both are done.");
    expect(endOf(spawn)).toEqual(["done"]);
    expect(endOf(message)).toEqual(["done", "Both are done."]);
  });

  it("stays with its work when the subagent gets more", () => {
    const spawn = call("spawnAgent", { [CHILD]: "running" });
    turn("1", "inProgress");
    turn("1", "completed", "One fails.");
    // Codex has not looked again since then.
    const message = call("sendInput", { [CHILD]: ["completed", "One fails."] });
    expect(endOf(message)).toEqual([undefined]);
    expect(subagents.ownedTurns).toEqual([[CHILD, undefined]]);
    turn("2", "inProgress");
    expect(endOf(message)).toEqual(["running"]);
    turn("2", "completed", "Fixed.");
    expect(endOf(message)).toEqual(["done", "Fixed."]);
    expect(endOf(spawn)).toEqual(["done", "One fails."]);
    expect(subagents.ownedTurns).toEqual([]);
  });

  it("is with the call that waits when the work is from an earlier turn", () => {
    const wait = call("wait", { [CHILD]: ["completed", "All fine."] });
    expect(endOf(wait)).toEqual(["done", "All fine."]);
    expect(endOf(call("closeAgent", { [CHILD]: "shutdown" }))).toEqual([
      "done",
    ]);
  });
});

describe("a message that interrupts a subagent", () => {
  it.each(["before", "after"])(
    "gets the next answer when Codex tells about it %s the turns",
    (order) => {
      const spawn = call("spawnAgent", { [CHILD]: "running" });
      turn("1", "inProgress");
      const send = () => call("sendInput", { [CHILD]: "interrupted" });
      let message = order === "before" ? send() : "";
      turn("1", "interrupted");
      turn("2", "inProgress");
      message ||= send();
      expect(endOf(spawn)).toEqual(["interrupted"]);
      expect(endOf(message)).toEqual(["running"]);

      turn("2", "completed", "Done.");
      expect(endOf(spawn)).toEqual(["interrupted"]);
      expect(endOf(message)).toEqual(["done", "Done."]);
    },
  );
});

describe("a call that did not wait long enough", () => {
  it("gets to know the end as well", () => {
    call("spawnAgent", { [CHILD]: "running" });
    turn("1", "inProgress");
    const wait = call("wait", { [CHILD]: "running" });
    expect(endOf(wait)).toEqual(["running"]);
    turn("1", "failed");
    expect(endOf(wait)).toEqual(["failed"]);
  });

  it("does not bring back a subagent that has ended just then", () => {
    const spawn = call("spawnAgent", { [CHILD]: "running" });
    turn("1", "inProgress");
    turn("1", "completed", "All fine.");
    const wait = call("wait", { [CHILD]: "running" });
    expect(endOf(spawn)).toEqual(["done", "All fine."]);
    expect(endOf(wait)).toEqual(["done"]);
  });
});

describe("when nobody follows them any more", () => {
  it("keeps the pending spawn when a message precedes the start event", () => {
    call("spawnAgent", { [CHILD]: "running" });
    call("sendInput", { [CHILD]: "running" });
    expect(subagents.ownedTurns).toEqual([[CHILD, undefined]]);
    turn("1", "inProgress");
    call("sendInput", { [CHILD]: "notFound" });
    expect(subagents.ownedTurns).toEqual([[CHILD, "1"]]);
    turn("1", "completed", "First.");
    expect(subagents.ownedTurns).toEqual([]);
  });
  it("owns a continuation even when only the wait saw the first answer", () => {
    call("spawnAgent", { [CHILD]: "running" });
    call("wait", { [CHILD]: ["completed", "Done."] });
    const next = call("sendInput", { [CHILD]: ["completed", "Done."] });
    expect(subagents.ownedTurns).toEqual([[CHILD, undefined]]);
    expect(subagents.isPreviousTurn(CHILD, "old", true)).toBe(true);
    turn("2", "inProgress");
    turn("2", "completed", "Second.");
    expect(endOf(next)).toEqual(["done", "Second."]);
    expect(subagents.ownedTurns).toEqual([]);
  });
  it("does not let an old completion after wait end a new request", () => {
    const spawn = call("spawnAgent", { [CHILD]: "running" });
    turn("1", "inProgress");
    call("wait", { [CHILD]: ["completed", "First."] });
    const message = call("sendInput", { [CHILD]: ["completed", "First."] });
    turn("1", "completed", "First.");
    expect(endOf(spawn)).toEqual(["done", "First."]);
    expect(endOf(message)).toEqual([undefined]);
    expect(subagents.ownedTurns).toEqual([[CHILD, undefined]]);
    turn("2", "inProgress");
    turn("2", "completed", "Second.");
    expect(endOf(message)).toEqual(["done", "Second."]);
  });
  it("does not treat a display path as a thread ID", () => {
    event("started", "/root/review");
    expect(subagents.ownedTurns).toEqual([]);
  });
  it("does not interrupt work only listed on a shared server", () => {
    turn("1", "inProgress");
    expect(subagents.ownedTurns).toEqual([]);
    call("listAgents", { [CHILD]: "running" });
    expect(subagents.ownedTurns).toEqual([]);
  });
  it("does not lose the end of a call when its child has no confirmed end", () => {
    const spawn = call("spawnAgent", { [CHILD]: "running" });
    turn("1", "inProgress");
    expect(subagents.ownedTurns).toEqual([[CHILD, "1"]]);
    subagents.breakOff(spawn, "canceled");
    subagents.leave();
    expect(shown.get(spawn)).toMatchObject({
      status: "canceled",
      agents: [{ id: CHILD, status: undefined }],
    });
  });
  it("only those at work can get an end, and the rest is unknown", () => {
    const spawn = call("spawnAgent", { [CHILD]: "running", other: "running" });
    const done = call("spawnAgent", { third: ["completed", "All fine."] });
    turn("1", "inProgress");
    subagents.leave("canceled");
    expect(endOf(spawn)).toEqual(["canceled"]);
    expect(endOf(spawn, "other")).toEqual([undefined]);
    expect(endOf(done, "third")).toEqual(["done", "All fine."]);
  });

  it("nothing is said about those that may go on", () => {
    const spawn = call("spawnAgent", { [CHILD]: "running" });
    turn("1", "inProgress");
    subagents.leave();
    expect(endOf(spawn)).toEqual([undefined]);
  });

  it("a call that was broken off with the turn does not go on either", () => {
    const last = new Map<string, ActivityItem>();
    const emitter = new RunEmitter((event) => {
      if (event.type === "activity") last.set(event.id, event.item);
    });
    const report = new TurnReport(emitter);
    const agentPath = "/root/review";
    const started = { type: "subAgentActivity", kind: "started" } as const;
    report.update({ ...started, id: "i1", agentPath, model: null }, false);
    expect(last.get("i1")).toMatchObject({
      status: "running",
      agents: [{ id: agentPath, status: "running" }],
    });

    report.settle("canceled");
    report.subagents.leave();
    expect(last.get("i1")).toMatchObject({
      status: "canceled",
      agents: [{ id: agentPath, status: undefined }],
    });
  });
});
