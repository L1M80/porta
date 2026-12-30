import { afterEach, beforeEach, it, expect } from "vitest";
import type { ThreadFrame } from "../../contract/index.js";
import { HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let thread: ThreadUnderTest;
let agent: ScriptedAdapter;
let runId: string;

beforeEach(async () => {
  lab = new HubLab();
  agent = new ScriptedAdapter({
    id: "codex",
    name: "Codex",
    script: ({ activity }) => {
      activity("cmd", {
        kind: "command",
        command: "PRIVATE",
        output: "PRIVATE",
      });
      activity("file", {
        kind: "file_change",
        description: "New cache",
        path: "lib/cache.ts",
        status: "done",
      });
      activity("fail", {
        kind: "file_change",
        description: "Not edited",
        status: "failed",
      });
      activity("child", {
        kind: "subagent",
        action: "invoke",
        title: "Worker",
        status: "done",
        agents: [
          {
            role: "Worker",
            typeName: "worker",
            details: [{ label: "Instructions", text: "PRIVATE" }],
          },
          {
            role: "Checker",
            typeName: "worker",
            details: [{ label: "Report", text: "Checked TTL." }],
          },
        ],
      });
      activity("parallel", {
        kind: "subagent",
        action: "manage",
        title: "Waiting",
        status: "running",
        agents: [
          {
            id: "unfinished",
            role: "Tester",
            typeName: "worker",
            status: "running",
            details: [{ label: "Report", text: "PRIVATE" }],
          },
          {
            id: "done",
            role: "Tester",
            typeName: "worker",
            status: "done",
            details: [
              { label: "Instructions", text: "PRIVATE" },
              { label: "Summary", text: "No race.", isResult: true },
            ],
          },
          {
            id: "failed",
            role: "Tester",
            typeName: "worker",
            status: "failed",
            details: [{ label: "Report", text: "PRIVATE", isResult: true }],
          },
        ],
      });
      return "Patch ready.\nCache entries expire.";
    },
  });
  ({ hub } = await lab.start({ local: [agent] }));
  const created = await hub.create({
    agents: [{ environmentId: "local", adapterId: "codex" }],
  });
  thread = new ThreadUnderTest(hub, created.thread.id);
  await thread.ask("Fix the cache.");
  runId = thread.runs[0].id;
});
afterEach(() => lab.dispose());

it("includes off-page sources in live and replayed pin frames, not in the event log", async () => {
  const { id } = thread;
  await thread.ask("A later note.", { to: [] });
  const { seq, runs } = hub.snapshot(id, 1);
  expect(runs).toHaveLength(0);
  const live: ThreadFrame[] = [];
  const replay: ThreadFrame[] = [];
  const stop = hub.subscribe(id, seq, (frame) => live.push(frame));
  const artifact = hub.pinArtifact(id, { runId });
  stop();
  hub.subscribe(id, seq, (frame) => replay.push(frame))();
  const frame = live.at(-1)!;
  expect(frame).toMatchObject({
    type: "event",
    event: { type: "artifact.saved", artifact },
    source: { run: thread.runs[0], approvals: [] },
  });
  expect(frame.type === "event" && frame.event).not.toHaveProperty("source");
  expect(replay.at(-1)).toEqual(frame);
});

it("links only completed deliverables and keeps the originals through unpin and task deletion", async () => {
  const { id } = thread;
  const task = hub.task(id, {
    action: "create",
    fields: { title: "Cache", paths: [], dependsOn: [] },
  })!;
  const source = { runId, itemId: "child", agentIndex: 1, taskId: task.id };
  const child = hub.pinArtifact(id, source);
  expect(hub.pinArtifact(id, source)).toEqual(child);
  const file = hub.pinArtifact(id, { runId, itemId: "file" });
  const result = hub.pinArtifact(id, { runId });
  expect(thread.snapshot.artifacts?.map((a) => a.kind)).toEqual([
    "child",
    "file",
    "answer",
  ]);
  expect(thread.snapshot.artifacts).toEqual([child, file, result]);
  expect(JSON.stringify(thread.snapshot.artifacts)).not.toContain("PRIVATE");
  await thread.ask("A later note.", { to: [] });
  hub.stop();
  ({ hub } = await lab.start({ local: [agent] }));
  expect(hub.snapshot(id, 1).runs.map((r) => r.id)).toContain(runId);
  expect(hub.artifact(id, result.id)).toBe(
    "Patch ready.\nCache entries expire.",
  );
  expect(hub.artifact(id, file.id)).toContain("lib/cache.ts");
  expect(hub.artifact(id, child.id)).toBe("Checked TTL.");
  hub.task(id, { action: "remove", id: task.id, revision: task.revision });
  expect(hub.snapshot(id, 1).artifacts![0].taskId).toBeUndefined();
  hub.unpinArtifact(id, child.id);
  hub.unpinArtifact(id, child.id);
  expect(() => hub.artifact(id, child.id)).toThrow("artifact");
  expect(hub.activity(id, runId).map((a) => a.id)).toContain("child");
  expect(agent.started).toHaveLength(1);
});

it("keeps a single copy when a task and thread both pinned the same result", () => {
  const { id } = thread;
  const task = hub.task(id, {
    action: "create",
    fields: { title: "Cache", paths: [], dependsOn: [] },
  })!;
  const answer = hub.pinArtifact(id, { runId });
  hub.pinArtifact(id, { runId, taskId: task.id });
  const file = hub.pinArtifact(id, { runId, itemId: "file", taskId: task.id });
  hub.task(id, { action: "remove", id: task.id, revision: task.revision });
  expect(thread.snapshot.artifacts).toEqual([
    answer,
    { ...file, taskId: undefined },
  ]);
});

it("tracks a finished child by its identity while another child is still working", () => {
  const source = { runId, itemId: "parallel" };
  const pin = hub.pinArtifact(thread.id, { ...source, agentIndex: 1 });
  expect(pin.childId).toBe("done");
  expect(pin.agentIndex).toBeUndefined();
  expect(hub.artifact(thread.id, pin.id)).toBe("No race.");
  expect(
    hub.pinArtifact(thread.id, { ...source, agentIndex: 0, childId: "done" }),
  ).toEqual(pin);
  expect(thread.snapshot.artifacts).toHaveLength(1);
  for (const childId of ["unknown", "unfinished", "failed"])
    expect(() =>
      hub.pinArtifact(thread.id, { ...source, agentIndex: 1, childId }),
    ).toThrow("result");
});

it("creates a shared task only for explicit promotion, never before source validation", () => {
  const request = { runId, newTask: "Integrate this result" };
  expect(() =>
    hub.pinArtifact(thread.id, { ...request, itemId: "cmd" }),
  ).toThrow("result");
  expect(thread.snapshot.tasks).toEqual([]);
  const pin = hub.pinArtifact(thread.id, request);
  expect(hub.pinArtifact(thread.id, request)).toEqual(pin);
  expect(thread.snapshot.tasks).toMatchObject([
    { id: pin.taskId, title: request.newTask },
  ]);
  expect(thread.runs).toHaveLength(1);
});

it("rejects invalid and foreign sources, instructions and failed operations", async () => {
  const other = await hub.create({
    agents: [{ environmentId: "local", adapterId: "codex" }],
  });
  expect(() => hub.pinArtifact(other.thread.id, { runId })).toThrow("run");
  for (const source of [
    { itemId: "cmd" },
    { itemId: "fail" },
    { itemId: "child" },
    { itemId: "child", agentIndex: 0 },
    { itemId: "child", agentIndex: 2 },
    { itemId: "file", agentIndex: 0 },
    { agentIndex: 1 },
    { taskId: "made-up" },
  ])
    expect(() => hub.pinArtifact(thread.id, { runId, ...source })).toThrow(
      "could not find",
    );
  expect(thread.snapshot.artifacts).toEqual([]);
});
