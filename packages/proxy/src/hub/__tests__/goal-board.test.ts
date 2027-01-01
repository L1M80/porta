import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RunTools } from "../../adapters/types.js";
import { gate, HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let thread: ThreadUnderTest;
let a: ScriptedAdapter;
let b: ScriptedAdapter;
const goal = "Implement the cache and cover edge cases";
const tasks = () => thread.snapshot.tasks!;
const discussion = () => thread.snapshot.thread.discussion!;
const start = (maxTurns = 16) =>
  hub.discuss(thread.id, { action: "start", goal, maxTurns });
const plan = {
  tasks: [
    { key: "test", title: "Test invalidation", dependsOn: ["cache"] },
    { key: "cache", title: "Implement LRU" },
  ],
};
const graph = async (tools: RunTools) =>
  JSON.parse(await tools.call("tasks_read", {}));
const review = "Independent check passed.\nGoal: verified";
const done = "Implemented.\nGoal: ready";
const whole = "Checked all requirements.\nGoal: ready";
const planned = "Recorded the dependency.\nGoal: continue";

beforeEach(async () => {
  lab = new HubLab();
  a = new ScriptedAdapter({ id: "alpha", name: "Alpha" });
  b = new ScriptedAdapter({ id: "beta", name: "Beta" });
  for (const agent of [a, b])
    agent.capabilities.accessLevels.push(
      { level: "auto", name: "Auto", description: "" },
      { level: "full", name: "Full", description: "" },
    );
  ({ hub } = await lab.start({ local: [a, b] }));
  const created = await hub.create({
    agents: [
      {
        adapterId: "alpha",
        environmentId: "local",
        access: "full",
        driver: true,
        cwd: "/repo",
      },
      {
        adapterId: "beta",
        environmentId: "local",
        access: "auto",
        cwd: "/repo",
      },
    ],
  });
  thread = new ThreadUnderTest(hub, created.thread.id);
  a.script = async ({ tools }) => {
    const live = await graph(tools!);
    if (live.currentTask) return done;
    if (live.tasks?.length) return whole;
    await tools!.call("tasks_plan", plan);
    return planned;
  };
  b.script = () => review;
});
afterEach(() => lab.dispose());

it("plans, claims, fixes a review, unblocks a successor, then verifies the whole goal independently", async () => {
  const calls: string[] = [];
  const evidence: string[] = [];
  let corrections = 0;
  let claim: RunTools | undefined;
  a.script = async ({ tools, prompt }) => {
    const live = await graph(tools!);
    if (!live.tasks) {
      claim = tools!;
      const result = await tools!.call("tasks_plan", plan);
      calls.push(
        (await tools!.call("tasks_plan", plan)) === result
          ? "same"
          : "duplicate",
      );
      const [test, cache] = JSON.parse(result);
      await tools!
        .call("tasks_claim", test)
        .catch((e) => calls.push(e.message));
      await tools!.call("tasks_claim", cache);
      const mine = await graph(tools!);
      calls.push(mine.currentTask);
      await tools!.call("tasks_report", { outcome: "submitted" });
      return "Evicts in insertion order.\nGoal: continue";
    }
    if (live.currentTask === "T2") {
      if (prompt.includes("Check hits")) corrections++;
      return "Hits now change recency.\nGoal: ready";
    }
    if (live.currentTask === "T1") {
      evidence.push(
        live.tasks.find((t: { id: string }) => t.id === "T2").done
          ? "dependency done"
          : "too early",
      );
      return done;
    }
    return whole;
  };
  b.script = async ({ tools }) => {
    const live = await graph(tools!);
    if (live.currentTask === "T2" && !corrections) {
      await tools!.call("tasks_report", { outcome: "changes" });
      return "Check hits before evicting.";
    }
    if (live.currentTask) {
      await tools!.call("tasks_report", { outcome: "accepted" });
      return "Passed all tests for " + live.currentTask;
    }
    return review;
  };
  start();
  await thread.settled();
  expect(calls).toEqual([
    "same",
    expect.stringMatching(/waiting for T2/),
    "T2",
  ]);
  expect(corrections).toBe(1);
  expect(evidence).toEqual(["dependency done"]);
  expect(tasks()).toMatchObject([
    { id: "T1", dependsOn: ["T2"], done: true },
    { id: "T2", done: true },
  ]);
  expect(thread.runs.map((r) => [r.taskId, r.role])).toEqual([
    ["T2", "driver"],
    ["T2", "reviewer"],
    ["T2", "driver"],
    ["T2", "reviewer"],
    ["T1", "driver"],
    ["T1", "reviewer"],
    [undefined, "driver"],
    [undefined, "reviewer"],
  ]);
  expect(discussion()).toMatchObject({
    endReason: "goal_verified",
    turnsUsed: 8,
  });
  expect(
    thread.snapshot.messages
      .filter((m) => m.authorId === "human")
      .map((m) => m.text),
  ).toEqual([goal]);
  expect(a.started.every((r) => r.access === "ask" && r.unasked)).toBe(true);
  expect(b.started.every((r) => r.access === "auto" && r.unasked)).toBe(true);
  expect([...a.started, ...b.started].every((r) => r.finalOnly)).toBe(true);
  await expect(graph(claim!)).rejects.toThrow();
});

it.each(["tool", "final line", "board edit"])(
  "uses the task Driver for work and corrections, then restores thread roles (%s)",
  async (via) => {
    const alpha = thread.participant("alpha");
    const beta = thread.participant("beta");
    const entry = { key: "cache", title: "Cache", driver: "@beta" };
    let reviews = 0;
    a.script = async ({ tools }) => {
      if (a.started.length === 1) {
        if (via === "final line")
          return (
            "Split up the work.\nGoal: plan " +
            JSON.stringify({ tasks: [entry] })
          );
        await tools!.call("tasks_plan", {
          tasks: [via === "tool" ? entry : { key: "cache", title: "Cache" }],
        });
        if (via === "board edit") hub.discuss(thread.id, { action: "pause" });
        return planned;
      }
      if (!(await graph(tools!)).currentTask) return whole;
      reviews++;
      if (reviews === 1) return "Handle eviction too.\nGoal: continue";
      return review;
    };
    b.script = async ({ tools }) => {
      if (!(await graph(tools!)).currentTask) return review;
      await tools!.call("tasks_report", { outcome: "submitted" });
      return reviews ? "Fixed eviction.\nGoal: ready" : done;
    };
    start();
    await thread.settled();
    if (via === "board edit") {
      const task = tasks()[0];
      expect(task).toMatchObject({ driverId: alpha, reviewerId: beta });
      hub.task(thread.id, {
        action: "edit",
        id: task.id,
        revision: task.revision,
        fields: { ...task, driverId: beta, reviewerId: alpha },
      });
      hub.discuss(thread.id, { action: "resume" });
      await thread.settled();
    }
    expect(tasks()).toMatchObject([
      { driverId: beta, reviewerId: alpha, done: true },
    ]);
    expect(thread.runs.map((r) => [r.taskId, r.participantId, r.role])).toEqual(
      [
        [undefined, alpha, "driver"],
        ["T1", beta, "driver"],
        ["T1", alpha, "reviewer"],
        ["T1", beta, "driver"],
        ["T1", alpha, "reviewer"],
        [undefined, alpha, "driver"],
        [undefined, beta, "reviewer"],
      ],
    );
    expect(b.prompts[0]).toContain("You are the Driver for T1.");
    expect(a.prompts[1]).toContain("You are a Reviewer for T1.");
    expect(b.prompts[1]).toContain("Handle eviction too.");
    expect(b.started[0]).toMatchObject({ access: "auto", unasked: true });
    expect(a.started[1]).toMatchObject({ access: "ask", unasked: true });
    expect(discussion().endReason).toBe("goal_verified");
  },
);

it("keeps manual work separate and rejects cycles, self-review and unknown assignees atomically", async () => {
  const faults: string[] = [];
  a.script = async ({ tools }) => {
    for (const request of [
      {
        tasks: [
          { key: "a", title: "A", parent: "b", dependsOn: ["b"] },
          { key: "b", title: "B" },
        ],
      },
      { tasks: [{ key: "a", title: "A", driver: "beta", reviewer: "beta" }] },
      { tasks: [{ key: "a", title: "A", driver: "absent" }] },
      { tasks: [{ key: "a", title: "A", dependsOn: ["T1"] }] },
      {
        tasks: [
          { key: "a", title: "A" },
          { key: "a", title: "B" },
        ],
      },
      { tasks: [{ key: "a", title: "A", paths: ["../repo"] }] },
    ])
      await tools!
        .call("tasks_plan", request)
        .catch((e) => faults.push(e.message));
    return whole;
  };
  const fields = {
    title: "Handwritten",
    driverId: thread.participant("alpha"),
    paths: [],
    dependsOn: [],
  };
  const manual = hub.task(thread.id, { action: "create", fields });
  start();
  await thread.settled();
  expect(faults).toHaveLength(6);
  expect(tasks()).toEqual([manual]);
  expect(discussion().endReason).toBe("goal_verified");
});

it("does not start work on an ordinary tool call or interpret plan text outside the goal", async () => {
  const {
    tasks: [one],
  } = plan;
  a.script = async ({ tools }) => {
    await tools!.call("tasks_plan", { tasks: [{ ...one, dependsOn: [] }] });
    return "Not an order.\nGoal: plan " + JSON.stringify(plan);
  };
  await thread.ask("@alpha Plan this.");
  expect(tasks().map((t) => t.title)).toEqual(["Test invalidation"]);
  expect(tasks()[0].goalMessageId).toBeUndefined();
  expect(thread.runs).toHaveLength(1);
  expect(a.prompts[0]).not.toContain("tasks_plan");
  expect(a.started[0].finalOnly).toBeUndefined();
});

it("makes a driver's plan the goal of the same discussion, not another human post", async () => {
  hub.discuss(thread.id, { action: "start", open: true, maxTurns: 9 });
  const id = discussion().id;
  const request = thread.post("@alpha Implement the cache and test it.");
  await thread.settled();
  expect(discussion()).toMatchObject({
    id,
    open: true,
    maxTurns: 9,
    goal: request.text,
    goalState: {
      messageId: request.id,
      auto: { requestId: request.id, agentId: thread.participant("alpha") },
    },
    endReason: "goal_verified",
  });
  expect(
    thread.snapshot.messages.filter((m) => m.authorId === request.authorId),
  ).toEqual([request]);
  expect(tasks().map((t) => [t.goalMessageId, t.done])).toEqual([
    [request.id, true],
    [request.id, true],
  ]);
  expect(a.prompts[0]).not.toContain("tasks_plan");
  expect(thread.runs[0]).toMatchObject({ automatic: false, access: "full" });
  expect(
    thread.runs.slice(1).every((r) => r.automatic && r.access !== "full"),
  ).toBe(true);
});

it("keeps a Whoever planner's mention without treating its reply as a goal verdict", async () => {
  a.script = async ({ tools }) => {
    if (!tools) return "[pass]";
    if (a.started.length === 1) {
      await tools.call("goal_set", { goal });
      return "@beta Which tests should we run?\nGoal: ready";
    }
    return whole;
  };
  hub.discuss(thread.id, { action: "start", open: true, maxTurns: 4 });
  await thread.ask("Add a cache and exercise it.", { to: [] });
  expect(discussion()).toMatchObject({
    goal,
    turnsUsed: 4,
    endReason: "goal_verified",
  });
  expect(thread.runs[1].participantId).toBe(thread.participant("beta"));
  expect(thread.runs[1].goalStep).toBeUndefined();
  expect(b.prompts.at(-1)).toContain("Alpha (@alpha)");
  expect(b.prompts.at(-1)).toContain("Goal summary by agent @alpha");
  expect(b.prompts.at(-1)).not.toContain("goal set by the user");
});

it.each(["mention", "checkpoint", "direct"])(
  "keeps the original request when planning after a human steer in a %s turn",
  async (kind) => {
    const hold = gate();
    let live: RunTools | undefined;
    const work = a.script;
    a.steer = async () => true;
    a.script = async (turn) => {
      if (live) return work(turn);
      if (kind === "checkpoint" && a.started.length === 1) {
        await turn.tools!.call("goal_set", { goal });
        return "Starting.";
      }
      live = turn.tools;
      await hold.opened;
      return planned;
    };
    b.script = () =>
      kind === "mention" && b.started.length === 1
        ? "@alpha Take a look."
        : review;
    hub.discuss(thread.id, { action: "start", maxTurns: 12 });
    const first = thread.post(
      kind === "mention"
        ? "@beta What do you think?"
        : "@alpha Implement eviction.",
    );
    await thread.waitFor(() => expect(live).toBeDefined());
    if (kind !== "direct")
      await expect(
        live!.call("goal_set", { goal: "Not requested." }),
      ).rejects.toThrow();
    const index = kind === "direct" ? 0 : 1;
    const run = thread.runs[index];
    expect(run.automatic).toBe(kind !== "direct");
    const update = thread.post("@alpha Add TTL tests.", {
      followUp: { mode: "steer", runIds: [run.id] },
    });
    await thread.waitFor(() =>
      expect(thread.runs[index].steers?.[0].status).toBe("accepted"),
    );
    await live!.call("tasks_plan", plan);
    hold.open();
    await thread.settled();
    expect(discussion()).toMatchObject({
      goal:
        kind === "mention"
          ? update.text
          : (kind === "direct" ? first.text : goal) + "\n" + update.text,
      goalState: {
        messageId: kind === "mention" ? update.id : first.id,
        auto: { requestId: update.id },
      },
      endReason: "goal_verified",
    });
    expect(
      tasks().every(
        (task) => task.goalMessageId === discussion().goalState?.messageId,
      ),
    ).toBe(true);
  },
);

it("accepts a live correction without replacing the auto goal's task IDs or deadline", async () => {
  const hold = gate();
  let live: RunTools | undefined;
  const worker = a.script;
  a.steer = async () => true;
  a.script = async (turn) => {
    if (live) return worker(turn);
    live = turn.tools;
    await live!.call("goal_set", { goal });
    await live!.call("tasks_plan", plan);
    await hold.opened;
    return "Planned.";
  };
  hub.discuss(thread.id, {
    action: "start",
    durationMinutes: 30,
    tokenBudget: 500000,
  });
  const { id, endsAt } = discussion();
  const first = thread.post("@alpha Implement the cache.");
  await thread.waitFor(() => expect(tasks()).toHaveLength(2));
  const updated = thread.post("@alpha Cover TTL too.", {
    followUp: { mode: "steer", runIds: [thread.runs[0].id] },
  });
  await thread.waitFor(() =>
    expect(thread.runs[0].steers?.[0].status).toBe("accepted"),
  );
  const revised = "Add the cache and test TTL";
  await live!.call("goal_set", { goal: revised });
  await live!.call("tasks_plan", plan);
  expect((await graph(live!)).goal).toBe(revised);
  hold.open();
  await thread.settled();
  expect(discussion()).toMatchObject({
    id,
    endsAt,
    tokenBudget: 500000,
    goal: revised,
    goalState: { messageId: first.id, auto: { requestId: updated.id } },
    endReason: "goal_verified",
  });
  expect(tasks().map((t) => t.id)).toEqual(["T1", "T2"]);
});

it("leaves a normal reply alone and only lends the goal tool to a planner", async () => {
  const toolsOf = (agent: ScriptedAdapter) => {
    const tools: string[][] = [];
    agent.script = ({ tools: available }) => {
      tools.push(available?.definitions.map((t) => t.name) ?? []);
      return "A reply.";
    };
    return tools;
  };
  const alpha = toolsOf(a);
  const beta = toolsOf(b);
  await thread.ask("@alpha Hi.");
  hub.discuss(thread.id, { action: "start", maxTurns: 3 });
  await thread.ask("@alpha Why?");
  await thread.ask("@beta Why?");
  expect(discussion().goal).toBeUndefined();
  hub.discuss(thread.id, { action: "change", maxTurns: 3, autoGoals: false });
  await thread.ask("@alpha Hi.");
  expect(alpha.map((tools) => tools.includes("goal_set"))).toEqual([
    false,
    true,
    false,
  ]);
  expect(beta).toEqual([["tasks_read"]]);
});

it("uses the request, not activity text, when a client starts work without board tools", async () => {
  const first = "@alpha Implement eviction.";
  const second = "@alpha Cover TTL as well.";
  const hold = gate();
  a.script = async ({ activity }) => {
    if (a.started.length === 1) {
      activity("read", { kind: "command", command: "pwd", status: "done" });
      activity("edit", {
        kind: "file_change",
        description: "Failed",
        status: "failed",
      });
      activity("think", {
        kind: "agent_message",
        text: "",
        reasoning: "private",
        plan: "private",
        status: "done",
      });
      return "Just a reply.";
    }
    if (a.started.length === 2) {
      activity("change", {
        kind: "file_change",
        description: "Private edit contents",
        status: "done",
      });
      await hold.opened;
      return "Added eviction.";
    }
    if (a.started.length === 3) {
      activity("one", {
        kind: "file_change",
        description: "Private contents",
        status: "done",
      });
      activity("two", {
        kind: "file_change",
        description: "Another change",
        status: "done",
      });
      return "Changed it.";
    }
    return whole;
  };
  hub.discuss(thread.id, { action: "start", maxTurns: 5 });
  await thread.ask("@alpha How does it work?");
  expect(discussion().goal).toBeUndefined();
  const request = thread.post(first);
  await thread.waitFor(() => expect(discussion().goal).toBe(first));
  const update = thread.post(second);
  hold.open();
  await thread.settled();
  expect(discussion()).toMatchObject({
    goal: first + "\n" + second,
    goalState: { messageId: request.id, auto: { requestId: update.id } },
    endReason: "goal_verified",
    turnsUsed: 2,
  });
});

it("does not infer goals from edits with discussion off, paused, opted out or stopped", async () => {
  a.script = ({ activity }) => {
    activity("one", {
      kind: "file_change",
      description: "Changed it",
      status: "done",
    });
    return "Done.";
  };
  await thread.ask("@alpha Edit.");
  expect(discussion()).toBeUndefined();
  hub.discuss(thread.id, { action: "start", maxTurns: 4, autoGoals: false });
  await thread.ask("@alpha Another edit.");
  expect(discussion().goal).toBeUndefined();
  hub.discuss(thread.id, { action: "change", maxTurns: 4 });
  hub.discuss(thread.id, { action: "pause" });
  await thread.ask("@alpha Edit again.");
  hub.discuss(thread.id, { action: "stop" });
  await thread.ask("@alpha Last edit.");
  expect(discussion().goal).toBeUndefined();
  expect(thread.runs.every((r) => !r.automatic)).toBe(true);
});

it("keeps manual edits in charge even when the original planner is still running", async () => {
  const hold = gate();
  let live: RunTools | undefined;
  a.script = async ({ tools }) => {
    if (live) return whole;
    live = tools;
    await live!.call("goal_set", { goal });
    await hold.opened;
    return "Planned.";
  };
  hub.discuss(thread.id, { action: "start", maxTurns: 4 });
  thread.post("@alpha Add eviction.");
  await thread.waitFor(() => expect(discussion().goal).toBe(goal));
  hub.discuss(thread.id, { action: "change", goal, maxTurns: 5 });
  expect(discussion().goalState?.auto).toBeDefined();
  hub.discuss(thread.id, {
    action: "change",
    goal: "Only measure latency.",
    maxTurns: 5,
  });
  await expect(live!.call("goal_set", { goal })).rejects.toThrow();
  hold.open();
  await thread.settled();
  expect(discussion().goal).toBe("Only measure latency.");
  expect(discussion().goalState?.auto).toBeUndefined();
  expect(b.prompts.at(-1)).toContain("goal set by the user:");
});

it.each(["pause", "stop", "replace", "newer", "disable"] as const)(
  "will not let an old turn set a goal after %s",
  async (change) => {
    const hold = gate();
    let live: RunTools | undefined;
    a.script = async ({ tools }) => {
      live = tools;
      await hold.opened;
      return "Okay.";
    };
    hub.discuss(thread.id, { action: "start", maxTurns: 4 });
    thread.post("@alpha First request");
    await thread.waitFor(() => expect(live).toBeDefined());
    if (change === "newer") thread.post("Actually wait.", { to: [] });
    else if (change === "replace")
      hub.discuss(thread.id, { action: "change", goal: "Manual", maxTurns: 4 });
    else if (change === "disable")
      hub.discuss(thread.id, {
        action: "change",
        autoGoals: false,
        maxTurns: 4,
      });
    else hub.discuss(thread.id, { action: change });
    await expect(live!.call("goal_set", { goal })).rejects.toThrow();
    await expect(live!.call("tasks_plan", plan)).rejects.toThrow();
    expect(discussion().goal).toBe(change === "replace" ? "Manual" : undefined);
    expect(tasks()).toHaveLength(0);
    hold.open();
  },
);

it("does not launch a team for an invalid plan or when the planner is stopped", async () => {
  const hold = gate();
  let live: RunTools | undefined;
  a.script = async ({ tools }) => {
    live = tools;
    await hold.opened;
    return "Planned.";
  };
  hub.discuss(thread.id, { action: "start", open: true, maxTurns: 6 });
  thread.post("@alpha Add a cache.");
  await thread.waitFor(() => expect(live).toBeDefined());
  await expect(
    live!.call("tasks_plan", { tasks: [plan.tasks[0]] }),
  ).rejects.toThrow();
  expect(discussion().goal).toBeUndefined();
  await live!.call("goal_set", { goal });
  await hub.cancelRun(thread.id, thread.runs[0].id);
  hold.open();
  await thread.settled();
  expect(discussion().status).toBe("paused");
  expect(thread.runs).toHaveLength(1);
});

it("cannot fall back to an edit after a declined goal operation", async () => {
  a.script = async ({ ask, activity }) => {
    await ask({
      kind: "tool",
      id: "board",
      title: "Allow tool?",
      subject: "goal_set",
      options: [{ id: "no", label: "No", intent: "deny" }],
    });
    activity("edit", {
      kind: "file_change",
      description: "Changed it",
      status: "done",
    });
    return "Changed it.";
  };
  hub.discuss(thread.id, { action: "start", maxTurns: 3 });
  thread.post("@alpha Add eviction.");
  await thread.waitFor(() => expect(thread.snapshot.approvals).toHaveLength(1));
  await hub.respond(thread.id, thread.snapshot.approvals[0].id, {
    optionId: "no",
  });
  await thread.settled();
  expect(discussion().goal).toBeUndefined();
  expect(thread.runs).toHaveLength(1);
});

it("does not promote an earlier status to a final verdict after hiding a plan", async () => {
  a.script = () =>
    a.started.length === 1 ? whole : "Need clarification.\nGoal: blocked";
  b.script = () => review + "\nGoal: plan " + JSON.stringify(plan);
  start();
  await thread.settled();
  expect(thread.runs).toHaveLength(3);
  expect(discussion().status).toBe("paused");
  expect(tasks()).toHaveLength(0);
  expect(thread.snapshot.messages[2].text).not.toContain("tasks");
});

it("keeps a goal private from a participant invited without its history, even for tasks created later", async () => {
  const hold = gate();
  const normal = a.script;
  a.script = async (run) => {
    if (a.started.length === 1) await hold.opened;
    return normal(run);
  };
  start();
  await thread.waitFor(() => expect(a.started).toHaveLength(1));
  const invited = await hub.invite(thread.id, {
    adapterId: "beta",
    environmentId: "local",
    share: { mode: "none" },
  });
  hold.open();
  await thread.settled();
  expect(discussion().endReason).toBe("goal_verified");
  let available: string[] = [];
  let board;
  b.script = async ({ tools }) => {
    available = tools!.definitions.map((t) => t.name);
    board = await graph(tools!);
    return "Reading.";
  };
  await thread.ask("What tasks are shared?", { to: [invited.id] });
  expect(available).toEqual(["tasks_read"]);
  expect(board).toBeDefined();
  expect(board).not.toHaveProperty("tasks");
});

it("lets a winning speaker claim work but never supplies tools on bids", async () => {
  hub.updateParticipant(thread.id, thread.participant("alpha"), {
    driver: false,
  });
  const normal = a.script;
  const bids: (RunTools | undefined)[] = [];
  a.script = async (run) => {
    if (a.started.length === 1) {
      bids.push(run.tools);
      return "Confidence: 0.9";
    }
    if (a.started.length === 2) {
      const assignments = JSON.parse(await run.tools!.call("tasks_plan", plan));
      await run.tools!.call("tasks_claim", assignments[1]);
      return done;
    }
    return normal(run);
  };
  b.script = ({ tools }) => {
    if (b.started.length === 1) {
      bids.push(tools);
      return "Confidence: 0.5";
    }
    return review;
  };
  hub.discuss(thread.id, { action: "start", goal, open: true, maxTurns: 10 });
  await thread.settled();
  expect(bids).toEqual([undefined, undefined]);
  expect(thread.runs.filter((r) => r.bid)).toHaveLength(2);
  expect(tasks().every((t) => t.done)).toBe(true);
  expect(discussion()).toMatchObject({
    endReason: "goal_verified",
    turnsUsed: 6,
  });
});

it("uses the same graph for a goal planner without MCP and keeps JSON out of the conversation", async () => {
  a.script = ({ prompt }) =>
    a.started.length === 1
      ? "Work split.\nGoal: plan " + JSON.stringify(plan)
      : prompt.includes("currentTask")
        ? done
        : whole;
  start();
  await thread.settled();
  expect(discussion().endReason).toBe("goal_verified");
  expect(tasks().map((t) => t.done)).toEqual([true, true]);
  expect(thread.snapshot.messages[1].text).toBe("Work split.\nGoal: continue");
});

it("scopes plan keys to the goal, even when a different task has the same ID", async () => {
  const manual = hub.task(thread.id, {
    action: "create",
    fields: { title: "Unrelated", paths: [], dependsOn: [] },
  });
  a.script = ({ prompt }) =>
    a.started.length === 1
      ? 'Together.\nGoal: plan {"tasks":[{"key":"T1","title":"Cache"},{"key":"T2","title":"Test","dependsOn":["T1"]}]}'
      : prompt.includes("currentTask")
        ? done
        : whole;
  start();
  await thread.settled();
  expect(tasks()[0]).toEqual(manual);
  expect(tasks().slice(1)).toMatchObject([
    { id: "T2", done: true },
    { id: "T3", dependsOn: ["T2"], done: true },
  ]);
  expect(discussion().endReason).toBe("goal_verified");
});

it("rejects new work from a turn missing a human correction", async () => {
  const hold = gate();
  let old: RunTools | undefined;
  a.script = async ({ tools }) => {
    old = tools;
    await hold.opened;
    return "Awaiting clarification.\nGoal: blocked";
  };
  start();
  await thread.waitFor(() => expect(old).toBeDefined());
  thread.post("Cancel the cache; just report timings.", { to: [] });
  await expect(old!.call("tasks_plan", plan)).rejects.toThrow("user");
  hold.open();
  await thread.settled();
  expect(tasks()).toHaveLength(0);
});

it("an invalidated in-turn claim cannot expand the goal by either channel", async () => {
  const hold = gate();
  let current: RunTools | undefined;
  a.script = async ({ tools }) => {
    const [task] = JSON.parse(
      await tools!.call("tasks_plan", {
        tasks: [{ key: "csv", title: "Export" }],
      }),
    );
    await tools!.call("tasks_claim", task);
    current = tools;
    await hold.opened;
    return "Old direction.\nGoal: plan " + JSON.stringify(plan);
  };
  start();
  await thread.waitFor(() => expect(current).toBeDefined());
  hub.discuss(thread.id, { action: "pause" });
  hub.task(thread.id, {
    action: "create",
    fields: { title: "Use JSON", parentId: "T1", dependsOn: [], paths: [] },
  });
  hub.discuss(thread.id, { action: "resume" });
  await expect(current!.call("tasks_plan", plan)).rejects.toThrow("changed");
  hold.open();
  await thread.settled();
  expect(tasks().map((t) => t.title)).toEqual(["Export", "Use JSON"]);
  expect(thread.runs).toHaveLength(1);
  expect(discussion().status).toBe("paused");
});

it("waits on children and adds a subtask inside a running assignment", async () => {
  let added = false;
  a.script = async ({ tools }) => {
    const { currentTask, tasks } = await graph(tools!);
    if (!tasks) {
      await tools!.call("tasks_plan", {
        tasks: [{ key: "build", title: "Integrate cache" }],
      });
      return planned;
    }
    if (currentTask === "T1" && !added) {
      added = true;
      await tools!.call("tasks_plan", {
        tasks: [{ key: "unit", title: "Check keys", parent: "T1" }],
      });
      return "Split out key analysis.\nGoal: continue";
    }
    return currentTask ? done : whole;
  };
  start();
  await thread.settled();
  expect(thread.runs.filter((r) => r.taskId).map((r) => r.taskId)).toEqual([
    "T1",
    "T2",
    "T2",
    "T1",
    "T1",
  ]);
  expect(tasks().every((t) => t.done)).toBe(true);
  expect(discussion().endReason).toBe("goal_verified");
});

it("does not unlock a successor on a staged, failed review or a stop", async () => {
  const hold = gate();
  let reviewer: RunTools | undefined;
  b.script = async ({ tools }) => {
    reviewer = tools;
    await tools!.call("tasks_report", { outcome: "accepted" });
    await hold.opened;
    throw new Error("Review failed");
  };
  start();
  await thread.waitFor(() => expect(reviewer).toBeDefined());
  expect(tasks().map((t) => t.done)).toEqual([false, false]);
  await expect(reviewer!.call("tasks_plan", plan)).rejects.toThrow();
  await expect(
    reviewer!.call("tasks_report", { outcome: "submitted" }),
  ).rejects.toThrow();
  hold.open();
  await thread.settled();
  expect(discussion().status).toBe("paused");
  expect(tasks().map((t) => t.done)).toEqual([false, false]);
  expect(thread.runs).toHaveLength(3);
  expect(() => hub.retryRun(thread.id, thread.runs[2].id)).toThrow(
    "Resume the goal",
  );
  await expect(graph(reviewer!)).rejects.toThrow();
});

it("refuses an entire batch reusing a key with different dependencies or files", async () => {
  const problems: string[] = [];
  a.script = async ({ tools }) => {
    const work = { key: "core", title: "Cache" };
    await tools!.call("tasks_plan", { tasks: [work] });
    for (const change of [{ dependsOn: ["tests"] }, { paths: ["tools"] }])
      await tools!
        .call("tasks_plan", {
          tasks: [
            { ...work, ...change },
            { key: "tests", title: "Tests" },
          ],
        })
        .catch((e) => problems.push(e.message));
    return "Waiting.\nGoal: blocked";
  };
  start();
  await thread.settled();
  expect(problems).toHaveLength(2);
  expect(tasks()).toMatchObject([{ title: "Cache", paths: [], dependsOn: [] }]);
});

it.each(["", "\n", "\u2028", "\u2029"])(
  "does not publish plan data when a paused planner finishes (%j)",
  async (separator) => {
    const hold = gate();
    a.script = async () => {
      await hold.opened;
      return (
        'A proposal.\nGoal: plan {"tasks":[{"key":"a","title":"Private' +
        separator +
        '","paths":["private/key"]}]}'
      );
    };
    start();
    await thread.waitFor(() => expect(a.started).toHaveLength(1));
    hub.discuss(thread.id, { action: "pause" });
    hold.open();
    await thread.settled();
    expect(tasks()).toHaveLength(0);
    expect(thread.snapshot.messages.at(-1)?.text).toBe("A proposal.");
  },
);

it.each(["plan", "review"])(
  "ignores a %s recovered by the agent's machine",
  async (stage) => {
    const agent = stage === "plan" ? a : b;
    const original = agent.startRun.bind(agent);
    let recovered = false;
    vi.spyOn(agent, "startRun").mockImplementationOnce((...args) => ({
      ...original(...args),
      get lookupOnly() {
        return recovered;
      },
    }));
    agent.script = async ({ tools }) => {
      if (stage === "review")
        await tools!.call("tasks_report", { outcome: "accepted" });
      recovered = true;
      return stage === "plan"
        ? "Ready.\nGoal: plan " + JSON.stringify(plan)
        : review;
    };
    start();
    await thread.settled();
    expect(discussion().status).toBe("paused");
    expect(tasks()).toHaveLength(stage === "plan" ? 0 : 2);
    expect(tasks().some((t) => t.done)).toBe(false);
  },
);

it.each([
  [true, "porta_board: tasks_plan"],
  [false, "porta_board: tasks_plan"],
  [false, "tasks_plan"],
] as const)(
  "never routes around a board approval and can work alongside a pending command (allow %s, %s)",
  async (allow, subject) => {
    const options = [
      { id: "yes", label: "Yes", intent: "allow" as const },
      { id: "no", label: "No", intent: "deny" as const },
    ];
    const hold = gate();
    a.script = async ({ ask, tools }) => {
      const waiting = ask({
        kind: "command",
        id: "other",
        title: "Command",
        options,
      });
      await ask({
        kind: "tool",
        id: "board",
        title: "Allow tool?",
        subject,
        options,
      });
      if (allow) await tools!.call("tasks_plan", plan);
      await hold.opened;
      await waiting;
      return allow
        ? "Waiting.\nGoal: blocked"
        : "Plan.\nGoal: plan " + JSON.stringify(plan);
    };
    start();
    await thread.waitFor(() =>
      expect(thread.snapshot.approvals).toHaveLength(2),
    );
    const approval = (id: string) =>
      thread.snapshot.approvals.find((r) => r.request.id === id)!;
    await hub.respond(thread.id, approval("board").id, {
      optionId: allow ? "yes" : "no",
    });
    if (allow) {
      await thread.waitFor(() => expect(tasks()).toHaveLength(2));
      expect(thread.runs[0].status).toBe("waiting");
    }
    await hub.respond(thread.id, approval("other").id, { optionId: "no" });
    hold.open();
    await thread.settled();
    expect(discussion().status).toBe("paused");
    expect(thread.runs).toHaveLength(1);
    expect(tasks()).toHaveLength(allow ? 2 : 0);
    expect(thread.snapshot.messages.at(-1)?.text).not.toContain("tasks");
  },
);

it("does not switch a reserved Driver while its native session is busy", async () => {
  const normal = a.script;
  a.script = async (run) => {
    const answer = await normal(run);
    if (a.started.length === 1) [...a.sessions.values()][0].isInUse = true;
    return answer;
  };
  start();
  await thread.waitFor(() =>
    expect(thread.runs[1]).toMatchObject({ status: "queued", taskId: "T2" }),
  );
  hub.discuss(thread.id, { action: "pause" });
  expect(() =>
    hub.updateParticipant(thread.id, thread.participant("beta"), {
      driver: true,
    }),
  ).toThrow("changing the Driver");
  [...a.sessions.values()][0].isInUse = false;
  hub.discuss(thread.id, { action: "resume" });
  await thread.settled();
  expect(discussion().endReason).toBe("goal_verified");
});

it("checks a queued review against the submission, not its delayed start time", async () => {
  await thread.ask("@beta Hello");
  const session = [...b.sessions.values()][0];
  session.isInUse = true;
  start();
  await thread.waitFor(() =>
    expect(thread.runs.at(-1)).toMatchObject({
      status: "queued",
      role: "reviewer",
    }),
  );
  thread.post("Handle empty caches too.", { to: [] });
  session.isInUse = false;
  await thread.settled();
  expect(
    thread.runs.filter((r) => r.taskId === "T2" && r.role === "driver"),
  ).toHaveLength(2);
  expect(discussion().endReason).toBe("goal_verified");
});

it("releases a queued goal reservation when a new prerequisite blocks it", async () => {
  const normal = a.script;
  a.script = async (run) => {
    const result = await normal(run);
    if (a.started.length === 1) [...a.sessions.values()][0].isInUse = true;
    return result;
  };
  start(7);
  await thread.waitFor(() =>
    expect(thread.runs[1]).toMatchObject({ status: "queued", taskId: "T2" }),
  );
  hub.discuss(thread.id, { action: "pause" });
  const child = hub.task(thread.id, {
    action: "create",
    fields: {
      title: "Inspect inputs",
      parentId: "T2",
      paths: [],
      dependsOn: [],
    },
  })!;
  [...a.sessions.values()][0].isInUse = false;
  hub.discuss(thread.id, { action: "resume" });
  await thread.settled();
  expect(a.started).toHaveLength(1);
  expect(discussion()).toMatchObject({ status: "paused", turnsUsed: 1 });
  hub.task(thread.id, {
    action: "finish",
    id: child.id,
    revision: child.revision,
  });
  hub.discuss(thread.id, { action: "resume" });
  await thread.settled();
  expect(discussion()).toMatchObject({
    turnsUsed: 7,
    endReason: "goal_verified",
  });
});

it("invalidates an in-flight review when a new child changes the scope", async () => {
  const hold = gate();
  const normal = a.script;
  a.script = (run) =>
    a.started.length === 3
      ? "Integrated key checks.\nGoal: ready"
      : normal(run);
  b.script = async () => {
    if (b.started.length === 1) await hold.opened;
    return b.started.length === 2
      ? "Verified invalid keys.\nGoal: verified"
      : review;
  };
  start();
  await thread.waitFor(() => expect(b.started).toHaveLength(1));
  const old = tasks()[1];
  const child = hub.task(thread.id, {
    action: "create",
    fields: {
      title: "Handle invalid keys",
      parentId: old.id,
      paths: [],
      dependsOn: [],
    },
  })!;
  expect(tasks()[1].reviewOf).toBeUndefined();
  expect(tasks()[1].revision).toBeGreaterThan(old.revision);
  hub.task(thread.id, {
    action: "finish",
    id: child.id,
    revision: child.revision,
  });
  hold.open();
  await thread.settled();
  expect(thread.runs[3]).toMatchObject({ role: "driver", taskId: old.id });
  expect(discussion().endReason).toBe("goal_verified");
});

it.each([true, false])(
  "protects the work under review while another task is ready (overlap %s)",
  async (overlap) => {
    const hold = gate();
    const normal = a.script;
    a.script = async (run) => {
      if (a.started.length !== 1) return normal(run);
      await run.tools!.call("tasks_plan", {
        tasks: [
          { key: "a", title: "One", paths: ["src"] },
          { key: "b", title: "Two", paths: [overlap ? "src/cache" : "tests"] },
        ],
      });
      return planned;
    };
    b.script = async () => {
      await hold.opened;
      return review;
    };
    start();
    await thread.waitFor(() => expect(b.started).toHaveLength(1));
    if (!overlap) await thread.waitFor(() => expect(a.started).toHaveLength(3));
    expect(thread.runs.some((r) => r.taskId === "T2")).toBe(!overlap);
    hold.open();
    await thread.settled();
    expect(discussion().endReason).toBe("goal_verified");
  },
);

it("drops stale checks and returns to the Driver when the human changes requirements", async () => {
  const hold = gate();
  b.script = async () => {
    if (b.started.length === 1) await hold.opened;
    return review;
  };
  start();
  await thread.waitFor(() => expect(b.started).toHaveLength(1));
  thread.post("Support TTL too.", { to: [] });
  hold.open();
  await thread.settled();
  expect(thread.runs[3]).toMatchObject({ taskId: "T2", role: "driver" });
  expect(a.prompts[2]).toContain("Support TTL too.");
  expect(
    thread.runs.filter((r) => r.taskId === "T2" && r.role === "reviewer"),
  ).toHaveLength(2);
  expect(discussion().endReason).toBe("goal_verified");
});

it("revokes old tools on a pause and never dispatches an old graph after replacing the goal", async () => {
  let old: RunTools | undefined;
  const hold = gate();
  a.script = async ({ tools }) => {
    if (a.started.length > 1) return whole;
    await tools!.call("tasks_plan", plan);
    old = tools;
    await hold.opened;
    return done;
  };
  start();
  await thread.waitFor(() => expect(old).toBeDefined());
  hub.discuss(thread.id, { action: "pause" });
  await expect(graph(old!)).rejects.toThrow();
  hub.discuss(thread.id, { action: "change", goal: "Different" });
  hub.discuss(thread.id, { action: "resume" });
  await expect(
    old!.call("tasks_claim", { id: "T2", revision: 1 }),
  ).rejects.toThrow();
  hold.open();
  await thread.settled();
  expect(tasks().every((t) => !t.done)).toBe(true);
  expect(thread.runs.every((r) => !r.taskId)).toBe(true);
  expect(discussion().endReason).toBe("goal_verified");
});

it("charges plan, work and review to the same limit", async () => {
  start(3);
  await thread.settled();
  expect(discussion()).toMatchObject({ turnsUsed: 3, endReason: "turn_limit" });
  expect(tasks().map((t) => t.done)).toEqual([false, true]);
});

it.each(["message", "edit"])(
  "does not sign off an outdated whole goal after a %s",
  async (change) => {
    const hold = gate();
    b.script = async () => {
      if (b.started.length === 3) await hold.opened;
      return review;
    };
    const normal = a.script;
    a.script = async (run) => {
      const result = await normal(run);
      if (change === "message" && a.started.length === 4)
        [...b.sessions.values()][0].isInUse = true;
      return result;
    };
    start();
    if (change === "message") {
      await thread.waitFor(() =>
        expect(thread.runs[6]).toMatchObject({ status: "queued" }),
      );
      thread.post("Check invalidation too.", { to: [] });
      [...b.sessions.values()][0].isInUse = false;
    } else {
      await thread.waitFor(() => expect(b.started).toHaveLength(3));
      const old = tasks()[0];
      hub.task(thread.id, {
        action: "edit",
        id: old.id,
        revision: old.revision,
        fields: { ...old, title: "Test expiry too" },
      });
    }
    hold.open();
    await thread.settled();
    expect(thread.runs[7]).toMatchObject({
      role: "driver",
      goalStep: "progress",
    });
    expect(discussion().endReason).toBe("goal_verified");
  },
);

it("keeps a submitted task across a pause and restart, without repeating the work", async () => {
  const hold = gate();
  let driver: RunTools | undefined;
  const normal = a.script;
  a.script = async (run) => {
    if (a.started.length === 2) {
      driver = run.tools;
      await hold.opened;
      return done;
    }
    return normal(run);
  };
  start();
  await thread.waitFor(() => expect(driver).toBeDefined());
  hub.discuss(thread.id, { action: "pause" });
  await expect(graph(driver!)).rejects.toThrow();
  hold.open();
  await thread.settled();
  expect(discussion().status).toBe("paused");
  const submitted = thread.runs[1].replyId;
  expect(submitted).toBeDefined();
  expect(tasks()[1].reviewOf).toBe(submitted);
  hub.stop();
  ({ hub } = await lab.start({ local: [a, b] }));
  thread = new ThreadUnderTest(hub, thread.id);
  expect(thread.runs).toHaveLength(2);
  hub.discuss(thread.id, { action: "resume" });
  await thread.settled();
  expect(thread.runs[2]).toMatchObject({
    taskId: "T2",
    role: "reviewer",
    triggerId: submitted,
  });
  expect(discussion().endReason).toBe("goal_verified");
});

it("does not accept a status alone, even after a staged vote", async () => {
  b.script = async ({ tools }) => {
    await tools!.call("tasks_report", { outcome: "accepted" });
    return "Goal: verified";
  };
  start();
  await thread.settled();
  expect(tasks().some((task) => task.done)).toBe(false);
  expect(discussion().status).toBe("paused");
  expect(thread.runs).toHaveLength(4);
});

it("lets an assigned Driver withdraw a staged submission on finding a failure", async () => {
  const normal = a.script;
  a.script = async (run) => {
    if (a.started.length !== 2) return normal(run);
    await run.tools!.call("tasks_report", { outcome: "submitted" });
    return "A test still fails.\nGoal: continue";
  };
  start();
  await thread.settled();
  expect(thread.runs[2]).toMatchObject({ role: "driver", taskId: "T2" });
  expect(discussion().endReason).toBe("goal_verified");
});

it("pauses on an invalid plan without creating tasks or publishing the JSON", async () => {
  a.script = () =>
    'The plan.\nGoal: plan {"tasks":[{"key":"x","title":"A","dependsOn":["x"]}]}';
  start();
  await thread.settled();
  expect(discussion()).toMatchObject({
    status: "paused",
    note: expect.stringContaining("cycle"),
  });
  expect(tasks()).toHaveLength(0);
  expect(thread.snapshot.messages.at(-1)?.text).toBe(
    "The plan.\nGoal: blocked",
  );
});

it.each(["stopped", "time_limit"])(
  "ignores a delayed verdict after %s",
  async (reason) => {
    const hold = gate();
    let reviewer: RunTools | undefined;
    b.script = async ({ tools }) => {
      reviewer = tools;
      await hold.opened;
      return review;
    };
    hub.discuss(thread.id, { action: "start", goal, durationMinutes: 1 });
    await thread.waitFor(() => expect(reviewer).toBeDefined());
    const clock = vi.spyOn(Date, "now");
    try {
      if (reason === "stopped") hub.discuss(thread.id, { action: "stop" });
      else clock.mockReturnValue(Date.parse(discussion().endsAt!) + 1);
      await expect(graph(reviewer!)).rejects.toThrow();
      hold.open();
      await thread.settled();
      expect(discussion().endReason).toBe(reason);
      expect(tasks().some((task) => task.done)).toBe(false);
    } finally {
      clock.mockRestore();
    }
  },
);

it("respects a human edit before resuming", async () => {
  const hold = gate();
  a.script = async ({ tools }) => {
    if (a.started.length === 1) {
      await tools!.call("tasks_plan", plan);
      await hold.opened;
      return planned;
    }
    return "Need input.\nGoal: blocked";
  };
  start();
  await thread.waitFor(() => expect(tasks()).toHaveLength(2));
  hub.discuss(thread.id, { action: "pause" });
  const task = tasks()[1];
  hub.task(thread.id, {
    action: "finish",
    id: task.id,
    revision: task.revision,
  });
  hold.open();
  await thread.settled();
  hub.discuss(thread.id, { action: "resume" });
  await thread.settled();
  expect(thread.runs[1].taskId).toBe("T1");
  expect(tasks()[1].done).toBe(true);
});

it.each([true, false])(
  "counts parallel reservations once and records the last worker's result (recovery %s)",
  async (recovered) => {
    hub.updateParticipant(thread.id, thread.participant("alpha"), {
      driver: false,
    });
    const hold = gate();
    a.script = async ({ tools }) => {
      if (a.started.length === 1) {
        await tools!.call("tasks_plan", {
          tasks: [
            { key: "基盤", title: "Backend", paths: ["server"] },
            { key: "画面", title: "Frontend", driver: "beta", paths: ["ui"] },
          ],
        });
        return planned;
      }
      await hold.opened;
      return done;
    };
    b.script = async () => {
      await thread.waitFor(() => expect(a.started).toHaveLength(2));
      return done;
    };
    if (recovered) {
      const original = b.startRun.bind(b);
      vi.spyOn(b, "startRun").mockImplementationOnce((...args) => ({
        ...original(...args),
        lookupOnly: true,
      }));
    }
    start(3);
    await thread.waitFor(() =>
      expect(thread.runs[2]?.status).toBe("completed"),
    );
    hold.open();
    await thread.settled();
    expect(discussion()).toMatchObject({
      turnsUsed: 3,
      endReason: "turn_limit",
    });
    expect(tasks()[0].reviewOf).toBeDefined();
    expect(!!tasks()[1].reviewOf).toBe(!recovered);
  },
);

it.each([true, false])(
  "runs only disjoint branches together even with a thread Driver (overlap %s)",
  async (overlap) => {
    const hold = gate();
    a.script = async ({ tools }) => {
      if (a.started.length === 1) {
        const assigned = await tools!.call("tasks_plan", {
          tasks: [
            { key: "x", title: "Backend", driver: "alpha", paths: ["src/lib"] },
            {
              key: "y",
              title: "Frontend",
              driver: "@beta",
              paths: [overlap ? "src/lib/file" : "src/web"],
            },
          ],
        });
        await tools!.call("tasks_claim", JSON.parse(assigned)[0]);
      }
      await hold.opened;
      return "Need a choice.\nGoal: blocked";
    };
    b.script = async () => {
      await hold.opened;
      return "Awaiting input.\nGoal: blocked";
    };
    start();
    await thread.waitFor(() => expect(thread.runs[0].taskId).toBe("T1"));
    if (!overlap) await thread.waitFor(() => expect(b.started).toHaveLength(1));
    expect(b.started.length).toBe(overlap ? 0 : 1);
    hold.open();
    await thread.settled();
    expect(discussion().status).toBe("paused");
  },
);
