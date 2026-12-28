/** What a discussion has used, also when Porta loses track of an agent. */

import { cpSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunResult } from "../../adapters/types.js";
import type { Discussion } from "../../contract/index.js";
import {
  CuttableLink,
  gate,
  HubLab,
  TestClient,
  type TestDirectory,
  ThreadUnderTest,
} from "../../testing/hub-harness.js";
import {
  ScriptedAdapter,
  type ScriptTools,
} from "../../testing/scripted-adapter.js";

let lab: HubLab;
let directory: TestDirectory;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
/** Porta's connection to Claude Code. */
let link: CuttableLink;
let thread: ThreadUnderTest;
/** What Claude Code can do in its turn, until `finish` ends it. */
let work: ScriptTools;
let finish: () => void;

beforeEach(() => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  link = new CuttableLink(claude);
  codex.script = () => "@claude your turn.";
  claude.script = async (tools) => {
    const end = gate();
    [work, finish] = [tools, end.open];
    tools.write("I am looking.");
    await end.opened;
    return "All is well.";
  };
});

afterEach(() => {
  vi.useRealTimers();
  lab.dispose();
});

async function open(where = lab) {
  const started = await where.start({ local: [codex, link] });
  directory = started.directory;
  return started.hub;
}

/** Starts a discussion, and waits until Claude Code works in it. */
async function begin(tokenBudget = 100_000_000): Promise<void> {
  const hub = await open();
  const { thread: created } = await hub.create({
    agents: ["codex", "claude"].map((adapterId) => ({
      environmentId: "local",
      adapterId,
    })),
  });
  thread = new ThreadUnderTest(hub, created.id);
  hub.discuss(thread.id, { action: "start", maxTurns: 9, tokenBudget });
  thread.post("@codex begin.");
  await claudeWorks();
}

const claudeWorks = () =>
  thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));

const usage = (totalTokens: number) => ({
  inputTokens: totalTokens,
  outputTokens: 0,
  totalTokens,
});
/** Claude Code says how much its turn has used so far. */
const uses = (totalTokens: number) => work.usage(usage(totalTokens));

/** Claude Code comes to the end, whether Porta follows it or not. */
async function complete(): Promise<void> {
  finish();
  const [session] = claude.sessions.values();
  await thread.waitFor(() =>
    expect(session.turns.at(-1)?.status).not.toBe("running"),
  );
}

/** Starts Porta over the data that it finds there. */
async function startAgain(where = lab): Promise<void> {
  thread = new ThreadUnderTest(await open(where), thread.id);
}

const discussion = (): Discussion => thread.snapshot.thread.discussion!;

describe("a turn that goes on while Porta restarts", () => {
  it("counts with all that it had used by then", async () => {
    await begin();
    uses(90_000);
    thread.hub.stop();
    await complete();
    await startAgain();
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe("Claude Code: All is well.");
    expect(discussion()).toMatchObject({
      status: "paused",
      tokensUsed: 90_000,
      // Nobody can tell what it used after that.
      tokensEstimated: true,
    });
  });

  it("can use up the budget", async () => {
    await begin(50_000);
    uses(90_000);
    thread.hub.stop();
    await complete();
    await startAgain();
    await thread.settled();
    expect(discussion()).toMatchObject({
      status: "ended",
      endReason: "token_budget",
    });
  });

  it("counts with its question when the agent says nothing about it", async () => {
    codex.script = () => `@claude your turn. ${"x".repeat(40_000)}`;
    await begin();
    thread.hub.stop();
    await complete();
    await startAgain();
    await thread.settled();
    expect(discussion().tokensUsed).toBeGreaterThan(10_000);
  });

  it("counts on when the agent only knows what it used since", async () => {
    await begin();
    uses(90_000);
    thread.hub.stop();
    const { recoverRun } = link;
    link.recoverRun = (request, listener) =>
      recoverRun.call(link, request, (event) => {
        if (event.type !== "usage") return listener(event);
        const since = event.usage.totalTokens - 90_000;
        if (since > 0)
          listener({ ...event, usage: { ...usage(since), estimated: true } });
      });
    await startAgain();
    await claudeWorks();
    uses(95_000);
    uses(97_000);
    await complete();
    await thread.settled();
    expect(discussion()).toMatchObject({
      tokensUsed: 97_000,
      tokensEstimated: true,
    });
  });

  it("counts once when the agent knows all that it used", async () => {
    await begin();
    uses(90_000);
    thread.hub.stop();
    await startAgain();
    await claudeWorks();
    uses(120_000);
    await complete();
    await thread.settled();
    expect(discussion().tokensUsed).toBe(120_000);
  });
});

describe("a turn whose connection was lost", () => {
  beforeEach(async () => {
    await begin();
    uses(90_000);
    link.cut();
    await thread.settled();
    expect(discussion()).toMatchObject({
      status: "paused",
      tokensUsed: 90_000,
    });
  });

  it("counts as incomplete, also when its answer is in the session", async () => {
    expect(discussion().tokensEstimated).toBe(true);
    await complete();
    link.restore();
    await thread.hub.refresh(thread.id);
    expect(thread.transcript.at(-1)).toBe("Claude Code: All is well.");
    expect(thread.runs[1].usage).toMatchObject({
      totalTokens: 90_000,
      estimated: true,
    });
  });

  it("stays counted when Porta looks it up", async () => {
    await complete();
    link.restore();
    thread.hub.stop();
    await startAgain();
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe("Claude Code: All is well.");
    expect(discussion().tokensUsed).toBe(90_000);
    expect(thread.runs[1].usage?.totalTokens).toBe(90_000);
  });

  it("does not pause the discussion again after the human has resumed it", async () => {
    thread.hub.discuss(thread.id, { action: "resume" });
    await claude.close(); // Its work was cut off, too.
    await complete();
    link.restore();
    await thread.hub.refresh(thread.id);
    await thread.settled();
    expect(thread.runs[1].error?.code).toBe("unfinished");
    expect(discussion().status).toBe("active");
  });

  it("pauses the discussion again when it is lost again after it went on", async () => {
    thread.hub.discuss(thread.id, { action: "resume" });
    vi.useFakeTimers({ toFake: ["performance"] });
    link.restore();
    await thread.hub.refresh(thread.id);
    expect(thread.runs[1].status).toBe("running");
    expect(discussion().status).toBe("active");

    vi.advanceTimersByTime(10_000);
    link.cut();
    await thread.settled();
    expect(discussion().status).toBe("paused");
  });

  const error = { code: "agent_error", message: "No connection." } as const;
  it.each<[string, RunResult, number]>([
    ["had failed", { status: "failed", text: "", error }, 0],
    ["was stopped there", { status: "canceled", text: "" }, 0],
    ["was cut off, but slowly", { status: "interrupted", text: "" }, 12_000],
  ])(
    "does not pause it again when Claude Code says that it %s",
    async (_case, result, delayMs) => {
      thread.hub.discuss(thread.id, { action: "resume" });
      vi.useFakeTimers({ toFake: ["performance"] });
      link.recoverRun = ({ nativeSessionId, nativeTurnId }, listener) => {
        queueMicrotask(() => {
          vi.advanceTimersByTime(delayMs);
          listener({ type: "session", nativeSessionId: nativeSessionId! });
          listener({ type: "accepted", nativeTurnId: nativeTurnId! });
          listener({ type: "finished", result });
        });
        return { cancel: async () => {}, respond: async () => {} };
      };
      link.restore();
      await thread.hub.refresh(thread.id);
      await thread.settled();
      expect(thread.runs[1].status).toBe(result.status);
      expect(discussion().status).toBe("active");
    },
  );

  it.each(["completed", "interrupted"])(
    "does not matter to a later discussion when it is %s",
    async (status) => {
      thread.hub.discuss(thread.id, { action: "stop" });
      thread.hub.discuss(thread.id, { action: "start", maxTurns: 3 });
      if (status === "interrupted") await claude.close();
      await complete();
      link.restore();
      directory.announce("local");
      await thread.waitFor(() =>
        expect(thread.runs[1].error?.code).not.toBe("connection_lost"),
      );
      await thread.settled();
      expect(thread.runs[1]).toMatchObject({ status, automatic: true });
      // Not even when the human stops it a moment later.
      await thread.hub.cancelRun(thread.id, thread.runs[1].id);
      expect(discussion()).toMatchObject({
        status: "active",
        turnsUsed: 0,
        tokensUsed: 0,
      });
    },
  );
});

it("a turn also counts after Porta gave up on stopping it", async () => {
  await begin();
  uses(90_000);
  await thread.hub.cancelRun(thread.id, thread.runs[1].id);
  await thread.settled();
  expect(thread.runs[1].error?.code).toBe("stop_unconfirmed");
  thread.hub.discuss(thread.id, { action: "resume" });
  uses(150_000);
  link.cut(); // Nobody will say more about it.
  expect(discussion()).toMatchObject({ status: "active", tokensUsed: 150_000 });
});

it("a turn that still does not stop does not pause the discussion again", async () => {
  await begin();
  await thread.hub.cancelRun(thread.id, thread.runs[1].id);
  link.cut();
  await thread.settled();
  thread.hub.discuss(thread.id, { action: "resume" });
  vi.useFakeTimers({ toFake: ["performance"] });
  link.restore();
  await thread.hub.refresh(thread.id);
  await claudeWorks();
  vi.advanceTimersByTime(10_000);
  await thread.settled();
  expect(thread.runs[1].error?.code).toBe("stop_unconfirmed");
  expect(discussion().status).toBe("active");
});

describe("a long turn", () => {
  let used: number;

  /** As if this much time went by, with a new count every five seconds. */
  function workFor(minutes: number): void {
    for (let count = 0; count < minutes * 12; count++) {
      vi.advanceTimersByTime(5_000);
      uses((used += 1_000));
    }
  }

  beforeEach(async () => {
    used = 0;
    vi.useFakeTimers({ toFake: ["performance"] });
    await begin();
  });

  it("saves what it has used, but seldom", async () => {
    const client = new TestClient(thread.hub, thread.id).connect();
    const saved = () => client.events("run.saved").length;
    workFor(0.5);
    expect(saved()).toBe(0);
    workFor(9.5);
    expect(saved()).toBeLessThanOrEqual(8);
    expect(discussion().tokensUsed).toBeGreaterThan(used * 0.75);
    workFor(50);
    expect(saved()).toBeLessThanOrEqual(16);
    expect(discussion().tokensUsed).toBeGreaterThan(used * 0.75);
  });

  it("still counts for the most part when Porta crashes", async () => {
    workFor(10);
    const crashed = new HubLab();
    const threads = (where: HubLab) => join(where.folder, "threads");
    cpSync(threads(lab), threads(crashed), { recursive: true });
    await complete();
    await startAgain(crashed);
    await thread.settled();
    expect(discussion().tokensUsed).toBeGreaterThan(used * 0.75);
    crashed.dispose();
  });
});
