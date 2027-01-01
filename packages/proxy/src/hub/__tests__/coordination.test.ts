import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AdapterError,
  type RunListener,
  type RunTools,
  type SteerRequest,
} from "../../adapters/types.js";
import type { WorkTask } from "../../contract/index.js";
import { gate, HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { picture, upload } from "../../testing/pictures.js";
import { ScriptedAdapter, isBid } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";
import { quotaOf } from "../listeners.js";

let lab: HubLab, hub: ThreadHub, thread: ThreadUnderTest;
let a: ScriptedAdapter, b: ScriptedAdapter, c: ScriptedAdapter;
let alpha: string, beta: string, gamma: string;
const board = () => thread.snapshot.tasks!;
const discussion = () => thread.snapshot.thread.discussion!;
const goal = "Ship the parser and tests";
const start = (maxTurns = 16) =>
  hub.discuss(thread.id, { action: "start", goal, maxTurns });
const ready = "Checked the deliverables.\nGoal: ready";
const verified = "Independent checks passed.\nGoal: verified";
const quota = (): never => {
  throw new AdapterError("quota_exhausted", "Usage limit reached.");
};
const plan = async (tools: RunTools) => {
  const [task] = JSON.parse(
    await tools.call("tasks_plan", {
      tasks: [
        {
          key: "parser",
          title: "Implement parser",
          driver: "alpha",
          reviewer: "beta",
        },
      ],
    }),
  );
  await tools.call("tasks_claim", task);
};

beforeEach(async () => {
  lab = new HubLab();
  [a, b, c] = ["alpha", "beta", "gamma"].map(
    (id) =>
      new ScriptedAdapter({ id, name: id, script: () => id + " answered." }),
  );
  ({ hub } = await lab.start({ local: [a, b, c] }));
  const created = await hub.create({
    agents: [a, b, c].map(({ id }) => ({
      adapterId: id,
      environmentId: "local",
      access: "edit",
      cwd: "/repo",
    })),
  });
  thread = new ThreadUnderTest(hub, created.thread.id);
  [alpha, beta, gamma] = [a, b, c].map(({ id }) => thread.participant(id));
});
afterEach(() => lab.dispose());

function task(title: string, driverId = alpha, reviewerId = beta) {
  return hub.task(thread.id, {
    action: "create",
    fields: { title, driverId, reviewerId, paths: [], dependsOn: [] },
  })!;
}
function work(t: WorkTask, review = false) {
  return hub.startTask(thread.id, {
    id: t.id,
    revision: t.revision,
    role: review ? "reviewer" : "driver",
    participantId: (review ? t.reviewerId : t.driverId)!,
    text: review ? "Review this." : "Implement this.",
    clientMessageId: randomUUID(),
  });
}

it.each(["open", "rotation"])(
  "does not call bystanders even for bids or passes (%s)",
  async (mode) => {
    const one = task("Parser");
    hub.discuss(thread.id, {
      action: "start",
      open: mode === "open",
      roundRobin: mode === "rotation",
      maxTurns: 12,
    });
    work(one);
    await thread.settled();
    expect(thread.runs.map((r) => r.participantId)).toEqual([alpha]);
    expect([b.started.length, c.started.length]).toEqual([0, 0]);
    work(board()[0], true);
    await thread.settled();
    expect([a.started.length, b.started.length, c.started.length]).toEqual([
      1, 1, 0,
    ]);
    await thread.ask("@gamma Separate question");
    expect([a.started.length, b.started.length, c.started.length]).toEqual([
      1, 1, 1,
    ]);
    await thread.ask("All reply now.", {
      to: [alpha, beta, gamma],
      parallel: true,
    });
    expect([a.started.length, b.started.length, c.started.length]).toEqual([
      2, 2, 2,
    ]);
  },
);

it("answers Whoever and a teammate before a pending task, while unrelated research continues", async () => {
  const research = gate();
  hub.updateParticipant(thread.id, alpha, { driver: true });
  c.script = async () => {
    await research.opened;
    return "Research done.";
  };
  a.script = async ({ tools }) => {
    if (a.started.length === 1) {
      await tools!.call("tasks_plan", {
        tasks: [{ key: "parse", title: "Implement parser", reviewer: "gamma" }],
      });
      return "Planned.";
    }
    if (a.started.length === 2) {
      if (tools)
        throw new Error("A side conversation must not replan the active goal");
      return "@beta Can you check the diagram?";
    }
    return ready;
  };
  b.script = () => "The diagram is correct.\nGoal: blocked";
  hub.discuss(thread.id, { action: "start", open: true, maxTurns: 12 });
  thread.post("@gamma Investigate another issue");
  await thread.waitFor(() => expect(c.started).toHaveLength(1));
  thread.post("@alpha Plan the parser");
  await thread.waitFor(() => expect(thread.runs[1].status).toBe("completed"));
  const before = discussion().goalState;
  expect(board()[0]).toMatchObject({ driverId: alpha, reviewerId: gamma });
  const question = thread.post("What about the diagram?", { to: [] });
  try {
    await thread.waitFor(() =>
      expect(thread.runs[3]?.status).toBe("completed"),
    );
    expect(thread.runs.map((r) => r.participantId)).toEqual([
      gamma,
      alpha,
      alpha,
      beta,
    ]);
    expect(thread.runs[0].status).toBe("running");
    expect(thread.runs[2]).toMatchObject({
      triggerId: question.id,
      role: "driver",
      access: "ask",
    });
    expect(thread.runs[3].triggerId).toBe(thread.runs[2].replyId);
    expect(a.prompts[1]).toContain(question.text);
    expect(b.prompts[0]).toContain("check the diagram");
    for (const run of thread.runs.slice(2)) {
      expect(run.taskId).toBeUndefined();
      expect(run.goalStep).toBeUndefined();
    }
    expect(a.started[1].prompt).not.toContain("Goal:");
    expect(b.started[0].prompt).not.toContain("Goal:");
    expect(discussion()).toMatchObject({
      status: "active",
      turnsUsed: 2,
      goalState: before,
      waiting: [],
    });
    expect(board()[0].revision).toBe(1);
  } finally {
    c.script = b.script = () => verified;
    research.open();
  }
  await thread.settled();
  expect(thread.runs[4]).toMatchObject({
    participantId: alpha,
    taskId: "T1",
    goalStep: "progress",
  });
  expect(board()[0].done).toBe(true);
  expect(discussion().endReason).toBe("goal_verified");
});

it("lets a free addressee speak while a goal task is running, preserving both reserved turns", async () => {
  const work = gate();
  a.script = async ({ tools }) => {
    await plan(tools!);
    await work.opened;
    return ready;
  };
  b.script = () => "@gamma Which output do you recommend?";
  c.script = () => "Use CSV.\nGoal: verified";
  start(2);
  await thread.waitFor(() => expect(thread.runs[0].taskId).toBe("T1"));
  thread.post("@beta Check the format.");
  try {
    await thread.waitFor(() =>
      expect(thread.runs[2]?.status).toBe("completed"),
    );
    expect(thread.runs[2]).toMatchObject({
      participantId: gamma,
      automatic: true,
    });
    expect(discussion()).toMatchObject({ status: "active", turnsUsed: 2 });
    expect(thread.runs[0].status).toBe("running");
  } finally {
    work.open();
  }
  await thread.settled();
  expect(discussion().endReason).toBe("turn_limit");
  expect(board()[0].done).toBe(false);
  expect(thread.runs).toHaveLength(3);
});

it("takes one round of bids from free agents for Whoever without giving the winner the goal", async () => {
  const research = gate();
  const vote = gate();
  c.script = async () => {
    await research.opened;
    return "Research complete.";
  };
  a.script = async ({ prompt }) => {
    if (!isBid(prompt)) return "Discuss this version.\nGoal: ready";
    await vote.opened;
    return "Confidence: 0.95";
  };
  b.script = () => "Confidence: 0.75";
  work(task("Research a separate issue", gamma));
  await thread.waitFor(() => expect(c.started).toHaveLength(1));
  hub.discuss(thread.id, { action: "start", goal, open: true, maxTurns: 1 });
  const question = thread.post("Which version?", { to: [] });
  try {
    await thread.waitFor(() =>
      expect(thread.runs[2]?.status).toBe("completed"),
    );
    expect(thread.runs).toHaveLength(3);
    // A completed task is now the last message, not the open question.
    research.open();
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("completed"));
    vote.open();
    await thread.waitFor(() =>
      expect(thread.runs[3]?.status).toBe("completed"),
    );
    expect(
      thread.runs.slice(1).map((r) => [r.participantId, !!r.bid, r.triggerId]),
    ).toEqual([
      [alpha, true, question.id],
      [beta, true, question.id],
      [alpha, false, question.id],
    ]);
    expect(discussion()).toMatchObject({
      turnsUsed: 1,
      endReason: "turn_limit",
      goalState: { checking: false },
    });
  } finally {
    vote.open();
    research.open();
  }
  await thread.settled();
});

it("handles a task worker's question before retrying, without duplicating a requested review", async () => {
  hub.updateParticipant(thread.id, alpha, { driver: true });
  a.script = async ({ tools }) => {
    if (a.started.length === 1) {
      await plan(tools!);
      return "@beta Which output format?\nGoal: continue";
    }
    if (a.started.length === 2) return "@beta Please review.\nGoal: ready";
    return ready;
  };
  b.script = () => (b.started.length === 1 ? "CSV.\nGoal: blocked" : verified);
  start();
  await thread.settled();
  expect(
    thread.runs.map((r) => [r.participantId, r.taskId, r.goalStep]),
  ).toEqual([
    [alpha, "T1", "progress"],
    [beta, undefined, undefined],
    [alpha, "T1", "progress"],
    [beta, "T1", "verify"],
    [alpha, undefined, "progress"],
    [beta, undefined, "verify"],
  ]);
  expect(b.prompts[0]).toContain("Which output format?");
  expect(b.started[0].prompt).not.toContain("Goal:");
  expect(discussion().endReason).toBe("goal_verified");
});

it("keeps a direct question's follow-on mention separate after a checkpoint finishes", async () => {
  const checkpoint = gate();
  const answer = gate();
  a.script = async () => {
    await checkpoint.opened;
    return "In progress.\nGoal: continue";
  };
  b.script = async () => {
    await answer.opened;
    return "@gamma Check the diagram.";
  };
  c.script = () => "Looks good.\nGoal: blocked";
  start(2);
  await thread.waitFor(() => expect(a.started).toHaveLength(1));
  thread.post("@beta Look at this diagram.");
  await thread.waitFor(() => expect(b.started).toHaveLength(1));
  checkpoint.open();
  await thread.waitFor(() => expect(thread.runs[0].status).toBe("completed"));
  answer.open();
  await thread.settled();
  expect(c.started[0].prompt).not.toContain("Goal:");
  expect(discussion().goalState?.checkpoint?.messageId).toBe(
    thread.runs[0].replyId,
  );
});

it("does not use a losing bid as an offer to take over the goal", async () => {
  const research = gate();
  c.script = async () => {
    await research.opened;
    return "";
  };
  a.script = ({ prompt, request }) =>
    isBid(prompt)
      ? "Confidence: 0.95"
      : request.optional
        ? "[pass]"
        : "Which release?\nGoal: blocked";
  b.script = () => "Confidence: 0.7";
  thread.post("@gamma Investigate");
  await thread.waitFor(() => expect(c.started).toHaveLength(1));
  hub.discuss(thread.id, { action: "start", goal, open: true, maxTurns: 5 });
  const question = thread.post("Which version?", { to: [] });
  try {
    await thread.waitFor(() =>
      expect(thread.runs[3]?.status).toBe("completed"),
    );
  } finally {
    research.open();
  }
  await thread.settled();
  expect(thread.runs[3].triggerId).toBe(question.id);
  expect(thread.runs[4]).toMatchObject({
    participantId: alpha,
    goalStep: "progress",
  });
  expect(b.started).toHaveLength(1);
});

it("returns to the task when teammates repeat the same handoff", async () => {
  hub.updateParticipant(thread.id, alpha, { driver: true });
  a.script = async ({ tools }) => {
    if (a.started.length > 1) return ready;
    await plan(tools!);
    return "@beta Which format?\nGoal: continue";
  };
  b.script = ({ request }) =>
    request.finalOnly ? verified : "@gamma Which format?";
  c.script = () => "@beta Which format?";
  start(8);
  await thread.settled();
  expect(board()[0].done).toBe(true);
  expect(discussion().endReason).toBe("goal_verified");
});

it("uses an explicit request to the goal verifier only once", async () => {
  hub.updateParticipant(thread.id, alpha, { driver: true });
  a.script = () =>
    a.started.length === 1 ? "@beta Check the parser.\nGoal: ready" : ready;
  b.script = () =>
    b.started.length === 1 ? "Missing tests.\nGoal: continue" : verified;
  start();
  await thread.settled();
  expect(thread.runs.map((r) => r.goalStep)).toEqual([
    "progress",
    "verify",
    "progress",
    "verify",
  ]);
  expect(discussion().endReason).toBe("goal_verified");
});

it("does not duplicate a Whoever steer or start another session for a busy Driver", async () => {
  const work = gate();
  hub.updateParticipant(thread.id, alpha, { driver: true });
  a.steer = vi.fn(async () => true);
  a.script = async () => {
    await work.opened;
    return ready;
  };
  thread.post("@alpha Look into this");
  await thread.waitFor(() => expect(thread.runs[0].canSteer).toBe(true));
  hub.discuss(thread.id, { action: "start", goal, open: true, maxTurns: 1 });
  const question = thread.post("One more detail", {
    to: [],
    followUp: { mode: "steer", runIds: [thread.runs[0].id] },
  });
  await thread.waitFor(() =>
    expect(thread.runs[0].messageIds).toContain(question.id),
  );
  expect(thread.runs).toHaveLength(1);
  work.open();
  await thread.settled();
  expect(a.steer).toHaveBeenCalledOnce();
  expect(thread.runs).toHaveLength(2);
  expect(thread.runs[1]).toMatchObject({
    participantId: alpha,
    goalStep: "progress",
  });
});

it("accounts for a running task when the side conversation uses up the remaining budget", async () => {
  const finish = gate();
  hub.updateParticipant(thread.id, alpha, { driver: true });
  a.script = async ({ tools, usage }) => {
    await plan(tools!);
    await finish.opened;
    usage({ inputTokens: 10000, outputTokens: 5000, totalTokens: 15000 });
    return ready;
  };
  b.script = () => "@gamma Can you check?";
  c.script = ({ usage }) => {
    usage({ inputTokens: 30000, outputTokens: 20000, totalTokens: 50000 });
    return "@beta One more question.";
  };
  hub.discuss(thread.id, {
    action: "start",
    goal,
    open: true,
    maxTurns: 10,
    tokenBudget: 50000,
  });
  await thread.waitFor(() => expect(thread.runs[0].taskId).toBe("T1"));
  thread.post("@beta Check something else");
  try {
    await thread.waitFor(() =>
      expect(thread.runs[2]?.status).toBe("completed"),
    );
    expect(discussion().status).toBe("active");
    expect(thread.runs).toHaveLength(3);
  } finally {
    finish.open();
  }
  await thread.settled();
  expect(discussion()).toMatchObject({
    tokensUsed: 65000,
    endReason: "token_budget",
  });
  expect(thread.runs).toHaveLength(3);
});

it("delivers a live task correction only to that worker, even with another job in flight", async () => {
  const wait = gate();
  a.steer = vi.fn(async (_request: SteerRequest) => true);
  c.steer = vi.fn(async (_request: SteerRequest) => true);
  a.script = c.script = async () => {
    await wait.opened;
    return "Finished.";
  };
  const t = task("Parser");
  hub.discuss(thread.id, { action: "start", open: true, maxTurns: 10 });
  const source = work(t);
  thread.post("@gamma Another job");
  await thread.waitFor(() =>
    expect(thread.runs.filter((r) => r.canSteer)).toHaveLength(2),
  );
  const m = thread.post("Also handle unicode.", {
    replyTo: { messageId: source.id },
    to: [],
    followUp: { mode: "steer", runIds: thread.runs.map((r) => r.id) },
  });
  await thread.waitFor(() => expect(a.steer).toHaveBeenCalledTimes(1));
  expect(m.taskId).toBe(t.id);
  expect(c.steer).not.toHaveBeenCalled();
  wait.open();
  await thread.settled();
  expect(b.started).toHaveLength(0);
  expect(thread.runs).toHaveLength(2);
});

it("keeps the latest task correction and pinned result but not unrelated history or private tool output", async () => {
  await thread.ask("@gamma unrelated notes");
  task("Unrelated board item", gamma);
  const t = task("Parser");
  a.script = ({ activity }) => {
    activity("cmd", {
      kind: "command",
      command: "never send a shell log",
      output: "sensitive detail",
      status: "done",
    });
    return "Build output\nparser.tar.gz";
  };
  work(t);
  await thread.settled();
  const answer = thread.runs.at(-1)!;
  const pin = hub.pinArtifact(thread.id, { runId: answer.id, taskId: t.id });
  const correction = thread.post("Retain v2 support.", {
    to: [alpha],
    replyTo: { messageId: answer.replyId! },
  });
  await thread.settled();
  work(board()[1], true);
  await thread.settled();
  const prompt = b.prompts[0];
  for (const word of [
    "Parser",
    pin.id,
    "parser.tar.gz",
    "Retain v2 support.",
    "Review this.",
  ])
    expect(prompt).toContain(word);
  expect(prompt).not.toMatch(/unrelated|shell log|sensitive detail/i);
  expect(thread.runs.at(-1)!.messageIds).toContain(correction.id);
  expect(thread.runs.at(-1)!.messageIds).not.toContain(
    thread.message("unrelated notes").id,
  );
  await thread.ask("@beta ordinary chat");
  expect(b.prompts.at(-1)).toContain("unrelated notes");
});

it("passes a submitted report and its sources to the reviewer and only its dependents", async () => {
  await thread.ask("@gamma very old topic");
  a.script = async ({ tools, prompt }) => {
    if (prompt.includes("Shared work:")) return ready;
    const [first] = JSON.parse(
      await tools!.call("tasks_plan", {
        tasks: [
          { key: "api", title: "Parser API", reviewer: "beta" },
          {
            key: "test",
            title: "Test parser",
            driver: "gamma",
            reviewer: "beta",
            dependsOn: ["api"],
          },
        ],
      }),
    );
    await tools!.call("tasks_claim", first);
    await tools!.call("tasks_report", {
      outcome: "submitted",
      decisions: ["Use UTF-8"],
      artifacts: ["src/parser.ts"],
      openQuestions: ["Benchmark?"],
    });
    return "Parser landed.\nGoal: ready";
  };
  b.script = ({ prompt }) =>
    prompt.includes("for T2.") ? "Tests verified.\nGoal: verified" : verified;
  c.script = () => "Added coverage.\nGoal: ready";
  start();
  await thread.settled();
  expect(discussion().endReason).toBe("goal_verified");
  for (const prompt of [b.prompts[0], c.prompts.at(-1)!]) {
    const handoff = JSON.parse(
      prompt.split("Task handoff:\n")[1].split("\n")[0],
    );
    const work = JSON.parse(prompt.split("Shared work:\n")[1].split("\n")[0]);
    expect(handoff.objective).toEqual({ task: work.currentTask });
    const title = work.currentTask === "T1" ? "Parser API" : "Test parser";
    expect(prompt.split(title)).toHaveLength(2);
    expect(handoff.decisions).toContainEqual(
      expect.objectContaining({
        by: "alpha",
        message: expect.any(Number),
        task: "T1",
        revision: expect.any(Number),
        decisions: ["Use UTF-8"],
      }),
    );
    expect(handoff.artifacts[0].results).toEqual(["src/parser.ts"]);
    expect(handoff.openQuestions[0].questions).toEqual(["Benchmark?"]);
    expect(prompt).not.toContain("very old topic");
  }
  expect(b.prompts[0]).not.toContain("Test parser");
  expect(board().every((t) => t.done)).toBe(true);
});

it("transfers an exhausted writer once with confirmed files and an independent review", async () => {
  let late: RunListener | undefined;
  const original = a.startRun.bind(a);
  vi.spyOn(a, "startRun").mockImplementation((request, listener, tools) => {
    late = listener;
    return original(request, listener, tools);
  });
  a.script = async ({ tools, activity, usage }) => {
    await plan(tools!);
    activity("file", {
      kind: "file_change",
      description: "private patch text",
      path: "/repo/src/parser.ts",
      status: "done",
    });
    activity("file2", {
      kind: "file_change",
      description: "other",
      path: "/other/private",
      status: "done",
    });
    usage({ inputTokens: 37, outputTokens: 3, totalTokens: 40 });
    return quota();
  };
  b.script = ({ prompt }) =>
    prompt.includes("Reviewer for T1") ? verified : ready;
  c.script = ({ prompt }) =>
    prompt.includes("Driver for T1") ? "Tests added.\nGoal: ready" : verified;
  start();
  await thread.settled();
  const [failed, replacement, check] = thread.runs;
  expect(failed.error?.code).toBe("quota_exhausted");
  expect(replacement).toMatchObject({
    takeoverOf: failed.id,
    participantId: gamma,
    taskId: "T1",
    role: "driver",
    access: "ask",
  });
  expect(replacement.notice).toMatch(
    /gamma took over T1 because alpha reached its quota/i,
  );
  expect(c.prompts[0]).toContain("src/parser.ts");
  expect(c.prompts[0]).not.toMatch(/private patch|other\/private/);
  expect(check).toMatchObject({
    participantId: beta,
    taskId: "T1",
    role: "reviewer",
  });
  expect(board()).toMatchObject([
    { driverId: gamma, reviewerId: beta, done: true },
  ]);
  expect(discussion()).toMatchObject({
    endReason: "goal_verified",
    turnsUsed: 5,
  });
  expect(discussion().tokensUsed).toBeGreaterThanOrEqual(40);
  expect(a.started).toHaveLength(1);
  expect(() => hub.retryRun(thread.id, failed.id)).toThrow(
    /took over|taken over/,
  );
  late!({
    type: "finished",
    result: { status: "completed", text: "Late report.\nGoal: ready" },
  });
  expect(thread.runs[0].status).toBe("failed");
  expect(thread.transcript.join(" ")).not.toContain("Late report");
});

it.each(["driver", "reviewer"])(
  "can use the thread Driver as a replacement for a delegated task's %s",
  async (role) => {
    hub.updateParticipant(thread.id, alpha, { driver: true });
    a.script = async ({ tools }) => {
      if (a.started.length > 1) return role === "driver" ? ready : verified;
      await tools!.call("tasks_plan", {
        tasks: [
          { key: "parse", title: "Parse", driver: "beta", reviewer: "gamma" },
        ],
      });
      return "Assigned.\nGoal: continue";
    };
    b.script = role === "driver" ? quota : () => ready;
    c.script = role === "reviewer" ? quota : () => verified;
    start(4);
    await thread.settled();
    const failed = thread.runs.find((r) => r.error?.code === "quota_exhausted");
    expect(failed).toBeDefined();
    expect(thread.runs.find((r) => r.takeoverOf)).toMatchObject({
      participantId: alpha,
      taskId: "T1",
      role,
      takeoverOf: failed!.id,
    });
    expect(board()[0]).toMatchObject({
      driverId: role === "driver" ? alpha : beta,
      reviewerId: role === "reviewer" ? alpha : gamma,
      done: true,
    });
  },
);

it("replaces a quota-limited reviewer without letting the writer approve its work", async () => {
  hub.updateParticipant(thread.id, alpha, { driver: true });
  a.script = async ({ tools, prompt }) => {
    if (!prompt.includes("Shared work:")) await plan(tools!);
    return ready;
  };
  b.script = quota;
  c.script = () => verified;
  start();
  await thread.settled();
  expect(thread.runs[2]).toMatchObject({
    role: "reviewer",
    taskId: "T1",
    participantId: gamma,
    takeoverOf: thread.runs[1].id,
  });
  expect(board()[0]).toMatchObject({
    driverId: alpha,
    reviewerId: gamma,
    done: true,
  });
  expect(a.started).toHaveLength(2);
  expect(b.started).toHaveLength(1);
  expect(discussion().endReason).toBe("goal_verified");
});

it.each(["pinned", "working", "ordinary error", "budget", "stopped", "paused"])(
  "does not transfer a %s turn",
  async (why) => {
    if (why === "pinned")
      hub.updateParticipant(thread.id, alpha, { driver: true });
    a.script = ({ activity }) => {
      if (why === "working")
        activity("shell", {
          kind: "command",
          command: "install",
          status: "running",
        });
      if (why === "ordinary error") throw new Error("Quota exhausted");
      if (why === "paused" || why === "stopped")
        hub.discuss(thread.id, { action: why === "paused" ? "pause" : "stop" });
      return quota();
    };
    start(why === "budget" ? 1 : 5);
    await thread.settled();
    expect(thread.runs).toHaveLength(1);
    expect(discussion().status).toBe(
      why === "budget" || why === "stopped" ? "ended" : "paused",
    );
    if (why === "pinned") expect(discussion().note).toMatch(/quota/);
    if (why === "working")
      expect(discussion().note).toMatch(/previous attempt/);
  },
);

it("exhausts alternatives without looping; restart preserves cooldown, explicit resume retries", async () => {
  a.script = b.script = c.script = quota;
  start();
  await thread.settled();
  expect(thread.runs.map((r) => r.participantId)).toEqual([alpha, beta, gamma]);
  expect(discussion()).toMatchObject({ status: "paused", turnsUsed: 3 });
  expect(discussion().note).toMatch(/quota/);
  hub.stop();
  ({ hub } = await lab.start({ local: [a, b, c] }));
  thread = new ThreadUnderTest(hub, thread.id);
  expect(quotaOf(discussion(), alpha)?.runId).toBe(thread.runs[0].id);
  a.script = b.script = c.script = () => ready;
  a.script = () => verified;
  hub.discuss(thread.id, { action: "resume" });
  await thread.settled();
  expect(discussion().endReason).toBe("goal_verified");
});

it("uses the provider's reset instant without another inference", async () => {
  const reset = Date.now() + 60_000;
  const original = a.startRun.bind(a);
  vi.spyOn(a, "startRun").mockImplementation((request, listener, tools) =>
    original(
      request,
      (event) => {
        if (event.type === "finished" && event.result.error)
          event.result.error.resetAt = new Date(reset).toISOString();
        listener(event);
      },
      tools,
    ),
  );
  hub.updateParticipant(thread.id, alpha, { driver: true });
  a.script = quota;
  start();
  await thread.settled();
  expect(quotaOf(discussion(), alpha)?.resetAt).toBe(
    new Date(reset).toISOString(),
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(reset);
  try {
    expect(quotaOf(discussion(), alpha)).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
  expect(thread.runs).toHaveLength(1);
});

it("never substitutes for a direct user request with discussion off", async () => {
  a.script = quota;
  await thread.ask("@alpha do this.");
  expect(thread.runs).toHaveLength(1);
  expect(discussion()).toBeUndefined();
});

it("checks other agents' availability without starting a turn on an offline adapter", async () => {
  a.script = quota;
  b.currentStatus = { state: "unavailable", detail: "offline" };
  c.script = () => "Need input.\nGoal: blocked";
  start();
  await thread.settled();
  expect(b.started).toHaveLength(0);
  expect(thread.runs.map((r) => r.participantId)).toEqual([alpha, gamma]);
  expect(discussion().status).toBe("paused");
});

it("never carries old replies or pinned output into a revised task", async () => {
  const t = task("An older proposal");
  a.script = () => "Discarded artifact";
  work(t);
  await thread.settled();
  hub.pinArtifact(thread.id, { runId: thread.runs[0].id, taskId: t.id });
  const revised = hub.task(thread.id, {
    action: "edit",
    id: t.id,
    revision: board()[0].revision,
    fields: { ...t, title: "New design" },
  })!;
  a.script = () => "Current artifact";
  work(revised);
  await thread.settled();
  work(board()[0], true);
  await thread.settled();
  expect(b.prompts[0]).toContain("Current artifact");
  expect(b.prompts[0]).not.toMatch(/Discarded artifact|older proposal/);
});

it("does not share an earlier task and pin with a new invitee", async () => {
  const id = (
    await hub.create({
      agents: ["alpha", "beta"].map((adapterId) => ({
        environmentId: "local",
        adapterId,
        access: "edit",
        cwd: "/repo",
      })),
    })
  ).thread.id;
  thread = new ThreadUnderTest(hub, id);
  alpha = thread.participant("alpha");
  beta = thread.participant("beta");
  const t = task("Original private title");
  a.script = () => "Original private submission";
  work(t);
  await thread.settled();
  hub.pinArtifact(thread.id, { runId: thread.runs[0].id, taskId: t.id });
  const invited = await hub.invite(thread.id, {
    environmentId: "local",
    adapterId: "gamma",
    access: "edit",
    cwd: "/repo",
    share: { mode: "none" },
  });
  const changed = hub.task(thread.id, {
    action: "edit",
    id: t.id,
    revision: board()[0].revision,
    fields: { ...t, reviewerId: invited.id },
  })!;
  work(changed, true);
  await thread.settled();
  expect(c.prompts[0]).toContain("Review this.");
  expect(c.prompts[0]).not.toContain("Original private");
});

it("keeps a refused steer scoped to its task while the queued turn waits", async () => {
  const wait = gate();
  a.steer = async () => false;
  a.script = async () => {
    await wait.opened;
    return "First result";
  };
  const t = task("Current work");
  task("Side project", gamma);
  hub.discuss(thread.id, { action: "start", open: true, maxTurns: 10 });
  work(t);
  await thread.waitFor(() => expect(thread.runs[0]?.canSteer).toBe(true));
  thread.post("Please do not remove support.", {
    to: [alpha],
    followUp: { mode: "steer", runIds: [thread.runs[0].id] },
  });
  await thread.waitFor(() => expect(thread.runs.at(-1)?.status).toBe("queued"));
  wait.open();
  await thread.settled();
  expect(a.prompts[1]).toContain("Please do not remove support.");
  expect(a.prompts[1]).not.toContain("Side project");
  expect([a.started.length, b.started.length, c.started.length]).toEqual([
    2, 0, 0,
  ]);
});

it("does not reassign a task after the user chose its worker", async () => {
  hub.updateParticipant(thread.id, alpha, { driver: true });
  a.script = async ({ tools }) => {
    await tools!.call("tasks_plan", {
      tasks: [{ key: "cache", title: "Parser" }],
    });
    hub.discuss(thread.id, { action: "pause" });
    return "Pause for changes.\nGoal: continue";
  };
  start();
  await thread.settled();
  const t = board()[0];
  hub.task(thread.id, {
    action: "edit",
    id: t.id,
    revision: t.revision,
    fields: { ...t, driverId: gamma },
  });
  c.script = quota;
  hub.discuss(thread.id, { action: "resume" });
  await thread.settled();
  expect(board()[0]).toMatchObject({ driverId: gamma, done: false });
  expect(thread.runs.map((r) => r.participantId)).toEqual([alpha, gamma]);
  expect(discussion().note).toMatch(/assignment/);
});

it("continues a two-agent goal only as far as independent review allows", async () => {
  const id = (
    await hub.create({
      agents: ["alpha", "beta"].map((adapterId) => ({
        environmentId: "local",
        adapterId,
        access: "edit",
        cwd: "/repo",
      })),
    })
  ).thread.id;
  thread = new ThreadUnderTest(hub, id);
  a.script = async ({ tools }) => {
    await plan(tools!);
    return quota();
  };
  b.script = () => ready;
  start();
  await thread.settled();
  expect(board()[0]).toMatchObject({
    driverId: thread.participant("beta"),
    reviewerId: thread.participant("alpha"),
    done: false,
  });
  expect(b.started).toHaveLength(1);
  expect(discussion()).toMatchObject({
    status: "paused",
    note: expect.stringMatching(/quota/),
  });
});

it("carries corrections to completed tasks through a fresh whole-goal check", async () => {
  const hold = gate();
  hub.updateParticipant(thread.id, alpha, { driver: true });
  a.script = async ({ tools, prompt }) => {
    if (!prompt.includes("Shared work:")) await plan(tools!);
    return prompt.includes("Preserve empty input")
      ? "Adjusted empty input.\nGoal: ready"
      : ready;
  };
  b.script = async ({ prompt }) => {
    if (!prompt.includes("Reviewer for T1")) await hold.opened;
    return verified;
  };
  hub.discuss(thread.id, { action: "start", open: true, goal, maxTurns: 10 });
  await thread.waitFor(() => expect(b.started).toHaveLength(2));
  expect(board()[0].done).toBe(true);
  thread.post("Preserve empty input", {
    to: [],
    replyTo: { messageId: thread.runs[0].replyId! },
  });
  hold.open();
  await thread.settled();
  expect(a.prompts[2]).toContain("Preserve empty input");
  expect(b.prompts[2]).toContain("Preserve empty input");
  expect(discussion().endReason).toBe("goal_verified");
});

it("drops a pin from ordinary chat when the destination task changes scope", async () => {
  a.script = () => "Superseded result";
  await thread.ask("@alpha first");
  const pin = hub.pinArtifact(thread.id, {
    runId: thread.runs[0].id,
    newTask: "First version",
  });
  const revised = hub.task(thread.id, {
    action: "edit",
    id: pin.taskId!,
    revision: board()[0].revision,
    fields: {
      title: "New scope",
      driverId: alpha,
      reviewerId: beta,
      dependsOn: [],
      paths: [],
    },
  })!;
  work(revised, true);
  await thread.settled();
  expect(b.prompts[0]).not.toContain("Superseded result");
});

it.each([undefined, "running", "done"] as const)(
  "waits for confirmed child termination (%s) before a transfer",
  async (status) => {
    const child = {
      id: "child",
      role: "writer",
      typeName: "Worker",
      details: [],
    };
    a.script = ({ activity }) => {
      activity("invoke", {
        kind: "subagent",
        action: "invoke",
        title: "Worker",
        status: "done",
        agents: [{ ...child, status }],
      });
      activity("list", {
        kind: "subagent",
        action: "manage",
        title: "List",
        status: "done",
        agents: [child],
      });
      return quota();
    };
    b.script = () => "Missing input.\nGoal: blocked";
    start();
    await thread.settled();
    expect(b.started).toHaveLength(status === "done" ? 1 : 0);
    expect(discussion().status).toBe("paused");
  },
);

it("keeps the full original question and its picture in a direct agent handoff", async () => {
  await thread.ask("@gamma Unrelated discussion.", {
    images: upload(picture("old")),
  });
  a.script = () => "@beta Can you check the diagram?";
  hub.discuss(thread.id, { action: "start", maxTurns: 5 });
  const text =
    "@alpha Review this. " + "Details. ".repeat(95) + "Keep the final label.";
  await thread.ask(text, { images: upload(picture("diagram")) });
  expect(b.started).toHaveLength(1);
  expect(b.prompts[0]).toContain(text);
  expect(b.prompts[0]).not.toContain("Unrelated discussion.");
  expect(b.started[0].images?.map((i) => i.data)).toEqual([
    picture("diagram").toString("base64"),
  ]);
});

it("keeps the actual human requirements when an agent summarizes an auto goal", async () => {
  hub.updateParticipant(thread.id, alpha, { driver: true });
  a.script = async ({ tools }) => {
    if (a.started.length === 1) await tools!.call("goal_set", { goal });
    return ready;
  };
  b.script = () => verified;
  hub.discuss(thread.id, { action: "start", maxTurns: 8 });
  const request = thread.post(
    "@alpha Replace the parser but retain all Unicode separators.",
  );
  await thread.settled();
  expect(discussion().endReason).toBe("goal_verified");
  expect(b.prompts[0]).toContain(request.text);
  expect(thread.runs.at(-1)?.messageIds).toContain(request.id);
});

it("uses the failed winning bidder's actual workspace and progress, not a runner-up bid", async () => {
  a.script = ({ prompt }) => (isBid(prompt) ? "Confidence: 0.8" : ready);
  b.script = ({ prompt, activity }) => {
    if (isBid(prompt)) return "Confidence: 1.0";
    activity("file", {
      kind: "file_change",
      status: "done",
      path: "/repo/winner.ts",
      description: "partial",
    });
    return quota();
  };
  c.script = ({ prompt }) => (isBid(prompt) ? "Confidence: 0.2" : verified);
  hub.discuss(thread.id, { action: "start", open: true, goal, maxTurns: 8 });
  await thread.settled();
  const [failed, replacement] = thread.runs.filter((r) => !r.bid);
  expect(failed.participantId).toBe(beta);
  expect(replacement).toMatchObject({
    participantId: alpha,
    takeoverOf: failed.id,
    goalStep: "progress",
  });
  expect(a.prompts[1]).toContain("winner.ts");
  expect(discussion().endReason).toBe("goal_verified");
});

it("steers the current task responder, not a previous claimant", async () => {
  const hold = gate();
  a.script = () => "Updated. @beta check please.";
  b.steer = vi.fn(async (_request: SteerRequest) => true);
  b.script = async () => {
    await hold.opened;
    return "Checked.";
  };
  hub.discuss(thread.id, { action: "start", open: true, maxTurns: 8 });
  work(task("Parser"));
  await thread.waitFor(() => expect(thread.runs[1]?.canSteer).toBe(true));
  const [writer, responder] = thread.runs;
  expect(responder.taskId).toBeUndefined();
  thread.post("Focus on compatibility.", {
    to: [],
    replyTo: { messageId: writer.replyId! },
    followUp: { mode: "steer", runIds: [responder.id] },
  });
  await thread.waitFor(() => expect(b.steer).toHaveBeenCalledOnce());
  hold.open();
  await thread.settled();
  expect(thread.runs).toHaveLength(2);
  expect(c.started).toHaveLength(0);
});

it("only bids on the linked task for an explicit ordered Everyone reply", async () => {
  await thread.ask("@alpha unrelated prior conversation");
  work(task("Parser"));
  await thread.settled();
  const answer = thread.runs.at(-1)!.replyId!;
  b.script = c.script = ({ prompt }) =>
    isBid(prompt) ? "Confidence: 0.5" : "Confirmed";
  await thread.ask("Review", {
    to: [alpha, beta, gamma],
    replyTo: { messageId: answer },
  });
  expect(b.started).toHaveLength(2);
  expect(c.started).toHaveLength(2);
  for (const prompt of [...b.prompts, ...c.prompts]) {
    expect(prompt).not.toContain("unrelated prior conversation");
    expect(prompt).toContain("Parser");
  }
});
