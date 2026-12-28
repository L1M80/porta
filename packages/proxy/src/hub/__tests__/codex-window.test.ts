/** Threads whose Codex session is open in another Codex window as well. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CodexAdapter } from "../../adapters/codex/adapter.js";
import {
  FakeCodex,
  reply,
  script,
  until,
} from "../../adapters/codex/__tests__/fake-codex.js";
import { HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

const GO_ON = "test/goOn";
const ANSWER = "test/answer";

let codex: FakeCodex;
let adapter: CodexAdapter;
let claude: ScriptedAdapter;
let gemini: ScriptedAdapter;
let lab: HubLab;
let hub: ThreadHub;
let sessionId: string;
let window: Awaited<ReturnType<FakeCodex["window"]>>;

beforeEach(async () => {
  codex = new FakeCodex();
  claude = new ScriptedAdapter({ id: "claude", name: "Claude" });
  gemini = new ScriptedAdapter({ id: "gemini", name: "Gemini" });
  lab = new HubLab();
  await startPorta();
  ({ sessionId } = await codex.complete(adapter, reply("One.")));
  window = await codex.window(sessionId);
});

afterEach(async () => {
  lab.dispose();
  await codex.dispose();
});

async function startPorta(): Promise<void> {
  adapter = codex.adapter({ timing: { lookMs: 10, quietMs: 150 } });
  ({ hub } = await lab.start({ local: [adapter, claude, gemini] }));
}

async function open(...others: string[]): Promise<ThreadUnderTest> {
  const agents = ["codex", ...others].map((adapterId) => ({
    environmentId: "local",
    adapterId,
    ...(adapterId === "codex" ? { nativeSessionId: sessionId } : {}),
  }));
  const { thread } = await hub.create({ agents });
  return new ThreadUnderTest(hub, thread.id);
}

/** Codex works in that window until it gets `GO_ON`. */
async function keepBusy(): Promise<void> {
  codex.next(script({ say: "The older answer.", pauseUntil: GO_ON }));
  await window.ask("The older question.");
}

const hint = (thread: ThreadUnderTest, text: string) =>
  thread.waitFor(() => expect(thread.runs.at(-1)!.hint).toContain(text));

describe("what Codex was doing in the other window", () => {
  beforeEach(keepBusy);

  it("stands above the answer that comes after it", async () => {
    const thread = await open();
    thread.post("The newer question.");
    await hint(thread, "still busy in its other window");
    codex.next(script({ say: "The newer answer.", pauseUntil: ANSWER }));
    window.send(GO_ON);
    const before = [
      "You: The newer question.",
      "You: The older question.",
      "Codex: The older answer.",
    ];
    await thread.waitFor(() =>
      expect(thread.transcript.slice(2)).toEqual(before),
    );
    window.send(ANSWER);
    await thread.settled();
    expect(thread.transcript.slice(2)).toEqual([
      ...before,
      "Codex: The newer answer.",
    ]);
  });

  it.each(["comes quickly", "came while Porta was away"])(
    "stands there too when that answer %s",
    async (how) => {
      let thread = await open();
      thread.post("The newer question.");
      await hint(thread, "still busy in its other window");
      const isAway = how !== "comes quickly";
      if (isAway) {
        hub.stop();
        await adapter.close();
      }
      codex.next(reply("The newer answer."));
      window.send(GO_ON);
      if (isAway) {
        await until(() => expect(codex.queue(sessionId)).toEqual([]));
        await startPorta();
        thread = new ThreadUnderTest(hub, thread.id);
      }
      await thread.settled();
      await hub.refresh(thread.id);
      expect(thread.transcript.slice(2)).toEqual([
        "You: The newer question.",
        "You: The older question.",
        "Codex: The older answer.",
        "Codex: The newer answer.",
      ]);
    },
  );

  it("stands there too when Codex answers here in the end", async () => {
    const thread = await open();
    thread.post("The newer question.");
    await hint(thread, "still busy in its other window");
    codex.next(reply("The newer answer."));
    await window.close();
    await thread.settled();
    expect(thread.transcript.slice(2)).toEqual([
      "You: The newer question.",
      "You: The older question.",
      "Codex: The newer answer.",
    ]);
  });

  it("does not hold up a discussion", async () => {
    const thread = await open("claude", "gemini");
    claude.script = () => "I like it.";
    gemini.script = () => "[pass]";
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 20 });
    const to = [thread.participant("claude")];
    await thread.ask("Is the plan good?", { to });
    const offered = thread.runs.find(({ optional, participantId }) => {
      return optional && participantId === thread.participant("codex");
    });
    expect(offered).toMatchObject({
      status: "failed",
      error: { code: "session_busy" },
    });
    // The human was not asked for a permission that leads to nothing.
    expect(thread.snapshot.approvals).toEqual([]);
    expect(codex.queue(sessionId)).toEqual([]);
    expect(gemini.started).toHaveLength(1);
  });
});

describe("a message that the other window has", () => {
  it("is answered before the next one, also when Porta's own Codex has crashed", async () => {
    await keepBusy();
    const others = codex.running();
    const thread = await open();
    thread.post("The first.");
    await hint(thread, "still busy in its other window");
    for (const pid of codex.running())
      if (!others.includes(pid)) process.kill(pid, "SIGKILL");
    await thread.waitFor(() =>
      expect(thread.runs[0].error?.code).toBe("connection_lost"),
    );

    thread.post("The second.");
    await thread.waitFor(() =>
      expect(thread.runs).toMatchObject([
        { status: "running", hint: expect.stringContaining("still busy") },
        { status: "queued" },
      ]),
    );
    expect(codex.queue(sessionId)).toEqual(["The first."]);
    codex.next(reply("Two."));
    codex.next(reply("Three."));
    window.send(GO_ON);
    await thread.settled();
    expect(thread.runs).toMatchObject([
      { status: "completed", replyId: thread.message("Two.").id },
      { status: "completed", replyId: thread.message("Three.").id },
    ]);
    expect(codex.queue(sessionId)).toEqual([]);
  });

  it("is followed again after a restart of Porta", async () => {
    // Codex takes it, but shortens the session before it begins.
    codex.next({ ...script({ say: "Two." }), prepareUntil: GO_ON });
    const thread = await open();
    thread.post("Go on.");
    await until(() => {
      expect(codex.sent("thread/queue/add")).toHaveLength(1);
      expect(codex.queue(sessionId)).toEqual([]);
    });
    hub.stop();
    await adapter.close();
    await startPorta();
    const after = new ThreadUnderTest(hub, thread.id);
    await hint(after, "answers there");
    const looks = () => codex.sent("thread/turns/list").length;
    const before = looks();
    await until(() => expect(looks()).toBeGreaterThan(before + 2));
    expect(after.runs).toMatchObject([{ status: "running" }]);
    window.send(GO_ON);
    await after.settled();
    expect(after.transcript.slice(2)).toEqual(["You: Go on.", "Codex: Two."]);
    expect(codex.sent("thread/queue/add")).toHaveLength(1);
  });
});
