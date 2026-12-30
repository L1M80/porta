import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gate, HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type {
  TaskFields,
  WorkTask,
  StartTaskRequest,
} from "../../contract/index.js";
import type { ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let thread: ThreadUnderTest;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
let driverId: string;
let reviewerId: string;

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({
    id: "codex",
    name: "Codex",
    script: () => "Tested.",
  });
  claude = new ScriptedAdapter({
    id: "claude",
    name: "Claude",
    script: () => "Implemented.",
  });
  for (const adapter of [codex, claude])
    adapter.capabilities.accessLevels.push({
      level: "auto",
      name: "Auto",
      description: "",
    });
  ({ hub } = await lab.start({ local: [codex, claude] }));
  const created = await hub.create({
    agents: [
      {
        environmentId: "local",
        adapterId: "codex",
        access: "auto",
        driver: true,
        cwd: "/repo",
      },
      {
        environmentId: "local",
        adapterId: "claude",
        access: "edit",
        cwd: "/repo",
      },
    ],
  });
  thread = new ThreadUnderTest(hub, created.thread.id);
  driverId = thread.participant("claude");
  reviewerId = thread.participant("codex");
});
afterEach(() => lab.dispose());

function create(fields: Partial<TaskFields> = {}) {
  return hub.task(thread.id, {
    action: "create",
    fields: {
      title: "Cache",
      driverId,
      reviewerId,
      dependsOn: [],
      paths: [],
      ...fields,
    },
  })!;
}
function edit(task: WorkTask, fields: Partial<TaskFields>) {
  return hub.task(thread.id, {
    action: "edit",
    id: task.id,
    revision: task.revision,
    fields: { ...task, ...fields },
  })!;
}
function change(
  { id, revision }: WorkTask,
  action: "finish" | "reopen" | "remove" = "finish",
) {
  return hub.task(thread.id, { action, id, revision })!;
}
function start(task: WorkTask, overrides: Partial<StartTaskRequest> = {}) {
  return hub.startTask(thread.id, {
    id: task.id,
    revision: task.revision,
    participantId: task.driverId!,
    role: "driver",
    text: "Implement the cache.",
    clientMessageId: randomUUID(),
    ...overrides,
  });
}

describe("thread task board", () => {
  it("checks roles, paths and graph edits on the authoritative board", () => {
    expect(() => create({ title: "  " })).toThrow("title");
    expect(() => create({ reviewerId: driverId })).toThrow(
      "different Reviewer",
    );
    expect(() => create({ driverId: "human" })).toThrow("participant");
    for (const path of ["/tmp/x", "src/../../x", "C:\\tmp", "src/*"])
      expect(() => create({ paths: [path] })).toThrow("project-relative");
    const root = create();
    const a = create({ parentId: root.id, paths: ["src//lib/", "src\\lib"] });
    expect(a.paths).toEqual(["src/lib"]);
    const b = create({ dependsOn: [a.id] });
    expect(() => edit(root, { parentId: a.id })).toThrow("cycle");
    expect(() => edit(a, { dependsOn: [b.id] })).toThrow("cycle");
    expect(() => edit(a, { dependsOn: [root.id] })).toThrow("cycle");
    expect(() => edit(a, { dependsOn: ["missing"] })).toThrow("dependency");
    expect(() => change(a, "remove")).toThrow("refers");
    expect(() => change(root)).toThrow("waiting");
    expect(() => start(b)).toThrow("waiting");
    expect(thread.snapshot.tasks).toEqual([root, a, b]);
    const done = change(a);
    change(b);
    expect(() => change(done, "reopen")).toThrow("waiting");
    expect(thread.runs).toEqual([]);
  });

  it("atomically reserves a task once across clients and releases only on a real end", async () => {
    const hold = gate();
    claude.script = async () => {
      await hold.opened;
      return "Answer.";
    };
    const a = create();
    const second = create({ dependsOn: [a.id] });
    const posted = start(a, { clientMessageId: "one" });
    expect(start(a, { clientMessageId: "one" })).toEqual(posted);
    expect(() => start(a)).toThrow("changed");
    const claimed = thread.snapshot.tasks![0];
    expect(() => change(claimed)).toThrow("in progress");
    expect(() => edit(claimed, { title: "Overwrite" })).toThrow("in progress");
    expect(() =>
      start(claimed, { role: "reviewer", participantId: reviewerId }),
    ).toThrow("in progress");
    expect(thread.runs).toHaveLength(1);
    expect(thread.transcript).toEqual(["You: Implement the cache."]);
    hold.open();
    await thread.settled();
    expect(() => start(second)).toThrow("waiting");
    const done = change(claimed);
    start(second);
    expect(() => change(done, "reopen")).toThrow("waiting");
    await thread.settled();
    expect(claude.started).toHaveLength(2);
  });

  it("uses a task-specific Driver and Reviewer without changing access or later conversation", async () => {
    const a = create();
    expect(() => start(a, { participantId: reviewerId })).toThrow("changed");
    start(a);
    await thread.settled();
    start(thread.snapshot.tasks![0], {
      role: "reviewer",
      participantId: reviewerId,
      text: "Check the cache.",
    });
    await thread.settled();
    await thread.ask("@claude Previous topic.");
    expect(thread.runs.map((r) => [r.taskId, r.role, r.access])).toEqual([
      [a.id, "driver", "edit"],
      [a.id, "reviewer", "auto"],
      [undefined, "reviewer", "ask"],
    ]);
    expect(claude.started[0].unasked).toBeUndefined();
    expect(codex.started[0].unasked).toBe(true);
    expect(claude.prompts[0]).toContain("You are the Driver");
    expect(codex.prompts[0]).toContain("You are a Reviewer");
    expect(thread.snapshot.tasks![0].done).toBe(false);
  });

  it("allows disjoint reservations, rejects ancestor paths and project-wide claims", async () => {
    const a = create({ paths: ["src/cache"] });
    const b = create({
      driverId: reviewerId,
      reviewerId: driverId,
      paths: ["src\\Cache\\page.ts"],
    });
    start(a);
    expect(() => start(b)).toThrow("reserves");
    const all = edit(b, { paths: [] });
    expect(() => start(all)).toThrow("reserves");
    const disjoint = edit(all, { paths: ["src/caches"] });
    start(disjoint);
    expect(thread.runs.map((r) => r.taskId)).toEqual([a.id, b.id]);
    await thread.settled();
  });

  it("does not batch ordinary questions across a task for the same agent", async () => {
    const hold = gate();
    claude.script = async () => {
      await hold.opened;
      return "Ready.";
    };
    const to = [driverId];
    thread.post("Busy.", { to });
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));
    const before = thread.post("Before.", { to });
    const task = create();
    const work = start(task);
    const after = thread.post("After.", { to });
    hold.open();
    await thread.settled();
    expect(thread.runs.slice(1).map((r) => [r.triggerId, r.taskId])).toEqual([
      [before.id, undefined],
      [work.id, task.id],
      [after.id, undefined],
    ]);
    expect(claude.prompts[1]).not.toContain("After.");
  });

  it("puts a refused correction before a later task without moving its run ID or role", async () => {
    const hold = gate();
    const receipt = gate();
    claude.steer = async () => {
      await receipt.opened;
      return false;
    };
    claude.script = async () => {
      await hold.opened;
      return "Ready.";
    };
    const to = [driverId];
    thread.post("Busy.", { to });
    await thread.waitFor(() => expect(thread.runs[0].canSteer).toBe(true));
    const correction = thread.post("Correction.", {
      to,
      followUp: { mode: "steer", runIds: [thread.runs[0].id] },
    });
    const task = create();
    const work = start(task);
    const queued = thread.runs[1].id;
    receipt.open();
    hold.open();
    await thread.settled();
    expect(claude.prompts[1]).toContain("Correction.");
    expect(claude.prompts[1]).not.toContain(work.text);
    expect(thread.runs[1]).toMatchObject({
      triggerId: correction.id,
      role: "reviewer",
    });
    expect(thread.runs[2]).toMatchObject({
      id: queued,
      triggerId: work.id,
      taskId: task.id,
      role: "driver",
    });
  });

  it("keeps task corrections and queued ordinary messages in separate roles", async () => {
    const hold = gate();
    claude.script = async () => {
      await hold.opened;
      return "Ready.";
    };
    const a = create();
    start(a);
    await thread.waitFor(() => expect(claude.started.length).toBe(1));
    thread.post("Also cover invalidation.", {
      to: [driverId],
      followUp: { mode: "steer", runIds: [thread.runs[0].id] },
    });
    thread.post("Unrelated.", { to: [driverId] });
    hold.open();
    await thread.settled();
    expect(thread.runs.map((r) => [r.taskId, r.role])).toEqual([
      [a.id, "driver"],
      [a.id, "driver"],
      [undefined, "reviewer"],
    ]);
    expect(claude.prompts[1]).not.toContain("Unrelated.");
  });

  it("reopens after cancellation, preserves retry claims and rejects outdated retries", async () => {
    const a = create();
    start(a);
    await hub.cancelRun(thread.id, thread.runs[0].id);
    await thread.settled();
    const retry = hub.retryRun(thread.id, thread.runs[0].id);
    expect(retry).toMatchObject({ taskId: a.id, role: "driver" });
    expect(() => start(thread.snapshot.tasks![0])).toThrow("in progress");
    await hub.cancelRun(thread.id, retry.id);
    await thread.settled();
    edit(thread.snapshot.tasks![0], { title: "Changed" });
    expect(() => hub.retryRun(thread.id, retry.id)).toThrow("changed");
  });

  it("does not create a second task when a reply is lost, even across a restart or deletion", async () => {
    const request = {
      action: "create" as const,
      clientTaskId: randomUUID(),
      fields: { title: "Cache", paths: [], dependsOn: [] },
    };
    const created = hub.task(thread.id, request)!;
    hub.stop();
    ({ hub } = await lab.start({ local: [codex, claude] }));
    expect(hub.task(thread.id, request)).toEqual(created);
    expect(hub.snapshot(thread.id, 1).tasks).toHaveLength(1);
    change(created, "remove");
    expect(hub.task(thread.id, request)).toBeUndefined();
    expect(hub.snapshot(thread.id, 1).tasks).toHaveLength(0);
  });

  it("recovers the board and latest activity outside the message page, without recycling ids", async () => {
    const a = create();
    change(create(), "remove");
    start(a);
    await thread.settled();
    const last = thread.runs[0];
    await thread.ask("An unrelated note.", { to: [] });
    hub.stop();
    ({ hub } = await lab.start({ local: [codex, claude] }));
    const page = hub.snapshot(thread.id, 1);
    expect(page.messages).toHaveLength(1);
    expect(page.runs).toContainEqual(last);
    expect(page.tasks).toMatchObject([{ id: a.id, revision: 2, done: false }]);
    expect(create().id).toBe("T3");
    expect(claude.started).toHaveLength(1);
  });
});
