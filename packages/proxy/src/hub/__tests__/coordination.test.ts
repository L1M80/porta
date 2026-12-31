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
    expect(handoff.objective.title).toMatch(/Parser API|Test parser/);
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
