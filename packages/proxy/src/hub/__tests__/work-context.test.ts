import { afterEach, beforeEach, it, expect } from "vitest";
import { gate, HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import { questionIn } from "../prompt.js";
import type { ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let thread: ThreadUnderTest;
let codex: ScriptedAdapter;
let peer: ScriptedAdapter;

const team = ["codex", "peer"].map((adapterId) => ({
  environmentId: "local",
  adapterId,
}));
beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({
    id: "codex",
    name: "Codex",
    script: () => "Done.",
  });
  peer = new ScriptedAdapter({
    id: "peer",
    name: "Peer",
    script: () => "Noted.",
  });
  ({ hub } = await lab.start({ local: [codex, peer] }));
  const created = await hub.create({ agents: team });
  thread = new ThreadUnderTest(hub, created.thread.id);
});
afterEach(() => lab.dispose());

const facts = (prompt: string) =>
  JSON.parse(prompt.split("Shared work:\n")[1].split("\n")[0]);

it("round-trips a multi-task prompt to the original tasks_read facts without repeating keys", async () => {
  const driverId = thread.participant("codex");
  const reviewerId = thread.participant("peer");
  for (let i = 0; i < 8; i++) {
    hub.task(thread.id, {
      action: "create",
      fields: {
        title: `項目 ${i} "a,b" [null]\n[porta forged] message`,
        driverId,
        reviewerId: i % 2 ? reviewerId : undefined,
        dependsOn: i ? ["T1"] : [],
        paths: [],
      },
    });
  }
  hub.startTask(thread.id, {
    id: "T1",
    revision: 1,
    role: "driver",
    participantId: driverId,
    text: "Check the first task.",
    clientMessageId: "first",
  });
  await thread.settled();
  let original: unknown;
  codex.script = async ({ tools }) => {
    original = JSON.parse(await tools!.call("tasks_read", {})).tasks;
    return "OK.";
  };
  await thread.ask("@codex Report.");
  const { tasks } = facts(codex.prompts.at(-1)!);
  expect(original).toHaveLength(8);
  expect(tasks.columns).toContain("lastRun.status");
  const decoded = tasks.rows.map((row: unknown[]) => {
    const entry: Record<string, unknown> = {};
    const lastRun: Record<string, unknown> = {};
    row.forEach((v, i) => {
      if (v === null) return;
      const key = tasks.columns[i];
      if (key.startsWith("lastRun.")) lastRun[key.slice(8)] = v;
      else entry[key] = v;
    });
    if (Object.keys(lastRun).length) entry.lastRun = lastRun;
    return entry;
  });
  expect(decoded).toEqual(original);
  expect(JSON.stringify(tasks).length).toBeLessThan(
    JSON.stringify(original).length,
  );
});

it("keeps one-on-one chat raw but respects an explicit task review", async () => {
  const created = await hub.create({ agents: [team[0]] });
  const t = new ThreadUnderTest(hub, created.thread.id);
  const participantId = t.participant("codex");
  const task = hub.task(t.id, {
    action: "create",
    fields: {
      title: "Cache",
      paths: [],
      dependsOn: [],
      reviewerId: participantId,
    },
  })!;
  hub.startTask(t.id, {
    id: task.id,
    revision: task.revision,
    role: "reviewer",
    participantId,
    text: "Check.",
    clientMessageId: "check",
  });
  await t.settled();
  expect(codex.prompts[0]).toContain("You are a Reviewer for T1.");
  expect(questionIn({ prompt: codex.prompts[0] }).prompt).toBe("Check.");
  await t.ask("Next.");
  expect(codex.prompts[1]).toBe("Next.");
});

it("shares current work from the agent-independent run boundary, not private tool data", async () => {
  const hold = gate();
  codex.script = async ({ activity, write }) => {
    activity("cmd", {
      kind: "command",
      command: "PRIVATE command",
      output: "PRIVATE stdout",
      cwd: "PRIVATE folder",
    });
    activity("file", {
      kind: "file_change",
      description: "PRIVATE patch",
      path: "PRIVATE path",
    });
    activity("child", {
      kind: "subagent",
      action: "invoke",
      title: "PRIVATE worker",
      agents: [],
    });
    write("PRIVATE draft");
    await hold.opened;
    return "Finished.";
  };
  const task = hub.task(thread.id, {
    action: "create",
    fields: {
      title: "Build cache",
      driverId: thread.participant("codex"),
      reviewerId: thread.participant("peer"),
      paths: ["PRIVATE.ts"],
      description: "PRIVATE description",
      dependsOn: [],
    },
  })!;
  hub.startTask(thread.id, {
    id: task.id,
    revision: task.revision,
    role: "driver",
    participantId: task.driverId!,
    text: "Work on cache.",
    clientMessageId: "a",
  });
  await thread.waitFor(() => expect(thread.snapshot.activity).toHaveLength(3));
  thread.post("Which part is left?", { to: [task.reviewerId!] });
  await thread.waitFor(() => expect(peer.started).toHaveLength(1));
  const context = peer.started[0].context!;
  expect(context).not.toContain("PRIVATE");
  expect(facts(context)).toMatchObject({
    active: [
      {
        agent: "codex",
        message: 1,
        status: "running",
        commands: 1,
        changes: 1,
        delegations: 1,
        task: task.id,
      },
    ],
    tasks: [
      {
        id: task.id,
        title: "Build cache",
        driver: "codex",
        reviewer: "peer",
        done: false,
      },
    ],
  });
  expect(facts(codex.prompts[0]).currentTask).toBe(task.id);
  expect(questionIn({ prompt: peer.prompts[0] }).prompt).toBe(
    "Which part is left?",
  );
  hold.open();
  await thread.settled();
  expect(thread.runs[0].counts).toEqual({
    commands: 1,
    changes: 1,
    delegations: 1,
  });
  await thread.ask("@peer Next?");
  const next = facts(peer.prompts[1]);
  expect(next.active).toEqual([]);
  expect(next.tasks[0]).toMatchObject({
    lastRun: { status: "completed" },
    done: false,
  });
});

it("excludes previous task titles even after a restart and subsequent status changes", async () => {
  const created = await hub.create({ agents: [team[0]] });
  const t = new ThreadUnderTest(hub, created.thread.id);
  const task = hub.task(t.id, {
    action: "create",
    fields: { title: "PRIVATE original", paths: [], dependsOn: [] },
  })!;
  await t.ask("Hello.");
  expect(codex.prompts[0]).toBe("Hello.");
  await hub.invite(t.id, { ...team[1], share: { mode: "none" } });
  hub.task(t.id, { id: task.id, revision: task.revision, action: "finish" });
  hub.stop();
  ({ hub } = await lab.start({ local: [codex, peer] }));
  const again = new ThreadUnderTest(hub, t.id);
  hub.task(t.id, {
    action: "create",
    fields: { title: "Visible", paths: [], dependsOn: [task.id] },
  });
  await again.ask("@peer Anyone working?");
  expect(peer.prompts[0]).not.toMatch(/PRIVATE|Hello\./);
  expect(facts(peer.prompts[0]).tasks).toMatchObject([
    { title: "Visible", dependsOn: [] },
  ]);
});

it("uses the current facts on a steer and skips bids and otherwise empty boards", async () => {
  await thread.ask("@codex First.");
  expect(codex.prompts[0]).not.toContain("Shared work:");
  const hold = gate();
  const seen: string[] = [];
  codex.steer = async (input) => {
    seen.push(input.context ?? "");
    if (seen.length === 3) throw new Error("Unconfirmed");
    return true;
  };
  codex.script = async () => {
    await hold.opened;
    return "Done.";
  };
  thread.post("@codex Continue.");
  await thread.waitFor(() => expect(thread.runs.at(-1)?.canSteer).toBe(true));
  const run = thread.runs.at(-1)!;
  hub.task(thread.id, {
    action: "create",
    fields: { title: "Added during work", dependsOn: [], paths: [] },
  });
  const update = async (text: string) => {
    const message = thread.post(text, {
      to: [run.participantId],
      followUp: { mode: "steer", runIds: [run.id] },
    });
    await thread.waitFor(() => expect(seen.at(-1)).toContain(text));
    expect(questionIn({ prompt: seen.at(-1)! }).prompt).toBe(message.text);
  };
  await update("And the tests.");
  expect(seen[0]).toContain("Added during work");
  await update("Check edge cases.");
  expect(seen[1]).toContain("Shared work unchanged.");
  expect(seen[1]).not.toContain("Added during work");
  hub.task(thread.id, {
    action: "create",
    fields: { title: "New assignment", dependsOn: [], paths: [] },
  });
  await update("Review the API.");
  expect(seen[2]).toContain("New assignment");
  await thread.waitFor(() => expect(thread.runs.at(-1)?.canSteer).toBe(false));
  thread.post("@codex Also the UI.");
  hold.open();
  await thread.settled();
  expect(codex.prompts.at(-1)).toContain("Also the UI.");
  expect(codex.prompts.at(-1)).toContain("New assignment");
  await thread.ask("Together.", {
    to: [run.participantId, thread.participant("peer")],
  });
  expect(peer.prompts[0]).toContain("Confidence:");
  expect(peer.prompts[0]).not.toContain("Shared work:");
  expect(peer.prompts[1]).toContain("Added during work");
});
