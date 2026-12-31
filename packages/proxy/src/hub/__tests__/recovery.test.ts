/** What happens to threads when Porta, an agent or a machine goes away. */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdapterError, type RunEvent } from "../../adapters/types.js";
import type { ApprovalResponse, RunErrorCode } from "../../contract/index.js";
import {
  CuttableLink,
  gate,
  HubLab,
  TestClient,
  ThreadUnderTest,
} from "../../testing/hub-harness.js";
import {
  ScriptedAdapter,
  type AgentScript,
} from "../../testing/scripted-adapter.js";

let lab: HubLab;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;

const CODEX = { environmentId: "local", adapterId: "codex" };
const CLAUDE = { environmentId: "local", adapterId: "claude" };

beforeEach(() => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
});

afterEach(() => {
  vi.useRealTimers();
  lab.dispose();
});

async function start() {
  const { hub, directory } = await lab.start({ local: [codex, claude] });
  return { hub, directory };
}

async function startThread() {
  const { hub } = await start();
  const { thread } = await hub.create({ agents: [CODEX, CLAUDE] });
  return new ThreadUnderTest(hub, thread.id);
}

/** Stops Porta and starts it again over the same data. The agents live on. */
async function restart(thread: ThreadUnderTest): Promise<ThreadUnderTest> {
  thread.hub.stop();
  const { hub } = await start();
  return new ThreadUnderTest(hub, thread.id);
}

/** The session that the agent goes on in. */
const sessionOf = (thread: ThreadUnderTest, handle: string) =>
  thread.snapshot.thread.participants.find((p) => p.handle === handle)?.agent
    ?.nativeSessionId;

describe("restarting Porta", () => {
  it("brings back the whole thread", async () => {
    codex.script = claude.script = () => "Fine.";
    const before = await startThread();
    await before.ask("@codex @claude your view?");
    const { messages, runs, thread } = before.snapshot;
    const after = await restart(before);
    expect(after.snapshot).toMatchObject({ messages, runs, thread });

    // The next question continues where everyone left off.
    await after.ask("@codex go on.");
    expect(codex.started[1].nativeSessionId).toBe(
      [...codex.sessions.keys()][0],
    );
    expect(codex.prompts[1]).not.toContain("your view?");
  });

  it("brings back every thread, each with its own session", async () => {
    const { hub } = await start();
    const before: ThreadUnderTest[] = [];
    for (const question of ["One?", "Two?", "Three?"]) {
      const { thread } = await hub.create({ agents: [CODEX] });
      before.push(new ThreadUnderTest(hub, thread.id));
      await before.at(-1)!.ask(question);
    }
    const sessions = before.map((thread) => sessionOf(thread, "codex"));
    expect(new Set(sessions).size).toBe(3);
    hub.stop();

    const { hub: second } = await start();
    const after = before.map(({ id }) => new ThreadUnderTest(second, id));
    for (const thread of after) await thread.ask("Go on.");
    expect(after.map(({ transcript }) => transcript[0])).toEqual([
      "You: One?",
      "You: Two?",
      "You: Three?",
    ]);
    expect(after.map((thread) => sessionOf(thread, "codex"))).toEqual(sessions);
  });

  it("serves clients that kept their position", async () => {
    const before = await startThread();
    const client = new TestClient(before.hub, before.id).connect();
    await before.ask("@codex one");
    client.disconnect();
    const after = await restart(before);
    await after.ask("@codex two");

    const frames: unknown[] = [];
    after.hub.subscribe(after.id, client.seq, (frame) => frames.push(frame));
    expect(frames[0]).toMatchObject({ type: "ready", seq: after.snapshot.seq });
    expect(frames[1]).toMatchObject({
      type: "event",
      event: { seq: client.seq + 1 },
    });
  });

  it("shows an answer in its place in the agent's own session", async () => {
    const before = await startThread();
    await before.ask("@codex begin.");
    const session = codex.sessions.get(sessionOf(before, "codex")!)!;
    const slow = gate();
    codex.script = async () => {
      codex.addTurn(session.id, "And the tests?", "They pass.");
      await slow.opened;
      return "Published.";
    };
    codex.onStart = () => codex.addTurn(session.id, "Is it ready?", "Yes.");
    before.post("@codex publish it.");
    await before.waitFor(() =>
      expect(before.runs[1].nativeTurnId).toBeDefined(),
    );
    before.hub.stop();
    slow.open();
    const { hub } = await start();
    const after = new ThreadUnderTest(hub, before.id);
    await after.settled();
    await hub.refresh(after.id);
    expect(after.transcript.slice(2)).toEqual([
      "You: @codex publish it.",
      "You: Is it ready?",
      "Codex: Yes.",
      "Codex: Published.",
      "You: And the tests?",
      "Codex: They pass.",
    ]);
  });

  it("picks up the answer the agent finished in the meantime", async () => {
    const before = await startThread();
    const slow = gate();
    codex.script = async () => {
      await slow.opened;
      return "Finished while Porta was away.";
    };
    before.post("@codex go.");
    await before.waitFor(() =>
      expect(before.runs[0].nativeTurnId).toBeDefined(),
    );
    before.hub.stop();
    slow.open();
    await before.waitFor(() =>
      expect([...codex.sessions.values()][0].turns[0].status).toBe("completed"),
    );

    const after = await restart(before);
    await after.settled();
    expect(after.transcript).toEqual([
      "You: @codex go.",
      "Codex: Finished while Porta was away.",
    ]);
    expect(after.runs).toMatchObject([{ status: "completed" }]);
    expect(codex.started).toHaveLength(1);
  });

  it("finds a session that the agent had only just made", async () => {
    const before = await startThread();
    const confirmed = gate();
    codex.forgetsEmptySessions = true;
    codex.confirm = () => confirmed.opened;
    codex.script = () => "Finished while Porta was away.";
    before.post("@codex go.");
    await before.waitFor(() =>
      expect(before.runs[0].nativeSessionId).toBeDefined(),
    );
    expect(sessionOf(before, "codex")).toBeUndefined();
    before.hub.stop();
    confirmed.open();
    await before.waitFor(() =>
      expect([...codex.sessions.values()][0].turns[0].status).toBe("completed"),
    );

    const after = await restart(before);
    await after.settled();
    expect(after.transcript).toEqual([
      "You: @codex go.",
      "Codex: Finished while Porta was away.",
    ]);
    expect(sessionOf(after, "codex")).toBe([...codex.sessions.keys()][0]);
  });

  it("does not go on in a session that the agent has forgotten", async () => {
    const thread = await startThread();
    codex.forgetsEmptySessions = true;
    codex.confirm = async () => {
      throw new Error("The connection was lost.");
    };
    await thread.ask("@codex go.");
    expect(thread.runs[0].status).toBe("failed");

    codex.confirm = async () => {};
    await thread.ask("@codex again.");
    expect(codex.started[1].nativeSessionId).toBeUndefined();
    expect(thread.runs[1].status).toBe("completed");
  });

  it("joins a run that is still going, with its open request", async () => {
    const before = await startThread();
    codex.script = async ({ write, ask }) => {
      write("Looking");
      const response = await ask({
        id: "r1",
        kind: "command",
        title: "Allow this command:",
        options: [{ id: "yes", intent: "allow", label: "Allow" }],
      });
      return JSON.stringify(response);
    };
    before.post("@codex go.");
    await before.waitFor(() =>
      expect(before.snapshot.approvals).toHaveLength(1),
    );
    const [approval] = before.snapshot.approvals;

    const after = await restart(before);
    await after.waitFor(() => expect(after.runs[0].status).toBe("waiting"));
    expect(after.snapshot.approvals).toEqual([approval]);
    await after.waitFor(() =>
      expect(after.snapshot.drafts[0]?.text).toBe("Looking"),
    );
    await after.hub.respond(after.id, approval.id, { optionId: "yes" });
    await after.settled();
    expect(after.transcript.at(-1)).toBe('Codex: {"optionId":"yes"}');
    expect(codex.started).toHaveLength(1);
  });

  it("closes a request that was answered in the agent's own client", async () => {
    const before = await startThread();
    const [answered, end] = [gate(), gate()];
    codex.script = async ({ ask, closeApproval }) => {
      const request = { id: "r1", kind: "tool" as const, title: "?" };
      void ask({ ...request, options: [] });
      await answered.opened;
      closeApproval("r1");
      await end.opened;
      return "Done.";
    };
    before.post("@codex go.");
    await before.waitFor(() => expect(before.runs[0].status).toBe("waiting"));
    before.hub.stop();
    answered.open();

    const after = await restart(before);
    await after.waitFor(() => expect(after.runs[0].status).toBe("running"));
    expect(after.snapshot.approvals).toMatchObject([{ status: "expired" }]);
    end.open();
    await after.settled();
    expect(after.transcript.at(-1)).toBe("Codex: Done.");
  });

  it("shows a run that cannot be continued, and does not repeat it", async () => {
    const before = await startThread();
    codex.script = async ({ write, signal }) => {
      write("I deleted half of");
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject()),
      );
      return "";
    };
    before.post("@codex clean up.");
    await before.waitFor(() =>
      expect(before.runs[0].nativeTurnId).toBeDefined(),
    );
    before.hub.stop();
    await codex.close(); // The agent goes down together with Porta.

    const after = await restart(before);
    await after.settled();
    expect(after.runs).toMatchObject([
      {
        status: "interrupted",
        error: {
          code: "unfinished",
          message:
            "Codex did not finish this turn. Check what it did before you try again.",
        },
      },
    ]);
    expect(after.message("I deleted half of").status).toBe("interrupted");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(codex.started).toHaveLength(1);

    // Only the human can ask again.
    codex.script = () => "Clean now.";
    after.hub.retryRun(after.id, after.runs[0].id);
    await after.settled();
    expect(codex.started).toHaveLength(2);
    expect(after.transcript.at(-1)).toBe("Codex: Clean now.");
  });

  it("does not send what was still waiting to be sent", async () => {
    const before = await startThread();
    const slow = gate();
    codex.script = async () => {
      await slow.opened;
      return "first answer";
    };
    before.post("@codex first");
    await before.waitFor(() =>
      expect(before.runs[0].nativeTurnId).toBeDefined(),
    );
    before.post("@codex second");
    const after = await restart(before);
    slow.open();
    await after.settled();

    expect(codex.started).toHaveLength(1);
    expect(
      after.runs.map(({ status, error }) => [status, error?.code]),
    ).toEqual([
      ["completed", undefined],
      ["interrupted", "server_stopped"],
    ]);
    expect(after.runs[1].error!.message).toContain("Nothing was sent.");
    // Only the human can still make a request of it.
    await after.ask("@codex third");
    expect(codex.prompts[1]).toContain(
      "which Porta could not deliver to you:\n@codex second",
    );
  });

  it("does not send it either when the look-up of another run ends at once", async () => {
    const link = new CuttableLink(claude);
    const machines = { server: [link], local: [codex] };
    const { hub } = await lab.start(machines);
    const { thread } = await hub.create({
      agents: [{ environmentId: "server", adapterId: "claude" }, CODEX],
    });
    const before = new ThreadUnderTest(hub, thread.id);
    const slow = gate();
    codex.script = claude.script = async () => {
      await slow.opened;
      return "Done.";
    };
    before.post("@claude @codex first");
    await before.waitFor(() =>
      expect(before.runs.filter((run) => run.nativeTurnId)).toHaveLength(2),
    );
    before.post("@codex second");
    before.hub.stop();
    link.cut();

    const again = await lab.start(machines);
    const after = new ThreadUnderTest(again.hub, thread.id);
    slow.open();
    await after.settled();
    expect(codex.started).toHaveLength(1);
    expect(
      after.runs.map(({ status, error }) => [status, error?.code]),
    ).toEqual([
      ["interrupted", "environment_offline"],
      ["completed", undefined],
      ["interrupted", "server_stopped"],
    ]);
  });

  it("says how to switch on an agent that is off", async () => {
    const before = await startThread();
    before.hub.stop();
    const { hub } = await lab.start({ local: [claude] });
    const thread = new ThreadUnderTest(hub, before.id);
    await thread.ask("@codex go.");
    expect(thread.runs[0]).toMatchObject({
      status: "failed",
      error: {
        code: "agent_unavailable",
        message:
          "Codex is off on local. To use it, set PORTA_AGENTS=claude,codex in the .env file of Porta there, and restart it.",
      },
    });
  });

  it("asks an agent that was missing at the start once it is back", async () => {
    const before = await startThread();
    const slow = gate();
    codex.script = async () => {
      await slow.opened;
      return "Done.";
    };
    before.post("@codex go.");
    await before.waitFor(() =>
      expect(before.runs[0]?.nativeTurnId).toBeDefined(),
    );
    before.hub.stop();
    slow.open();

    const { hub } = await lab.start({ local: [claude] });
    const without = new ThreadUnderTest(hub, before.id);
    await without.settled();
    expect(without.runs[0]).toMatchObject({
      status: "interrupted",
      error: {
        message:
          "Porta could not ask Codex how this turn ended. Check what it did before you try again.",
      },
    });

    // The next start without it has nothing new to say.
    const { seq } = without.snapshot;
    hub.stop();
    const again = await lab.start({ local: [claude] });
    expect(again.hub.snapshot(before.id, 1).seq).toBe(seq);
    again.hub.stop();

    const after = await restart(without);
    await after.settled();
    expect(after.runs[0].status).toBe("completed");
    expect(after.runs[0].error).toBeUndefined();
    expect(after.transcript).toEqual(["You: @codex go.", "Codex: Done."]);
    expect(codex.started).toHaveLength(1);
  });

  it("holds a handoff that arrives after restart without switching off the discussion", async () => {
    const before = await startThread();
    const slow = gate();
    codex.script = async () => {
      await slow.opened;
      return "@claude your turn.";
    };
    before.hub.discuss(before.id, { action: "start", maxTurns: 5 });
    before.post("@codex begin.");
    await before.waitFor(() =>
      expect(before.runs[0].nativeTurnId).toBeDefined(),
    );
    const after = await restart(before);
    slow.open();
    await after.settled();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(after.snapshot.thread.discussion).toMatchObject({
      status: "active",
      waiting: [],
      restart: { waiting: [{ participantId: after.participant("claude") }] },
    });
    expect(claude.started).toEqual([]);
    after.hub.discuss(after.id, { action: "resumePrevious" });
    await after.waitFor(() => expect(claude.started).not.toEqual([]));
  });

  it("finds a run whose confirmation was lost", async () => {
    const before = await startThread();
    codex.addSession({ id: "s-1", title: "s-1" });
    const { thread } = await before.hub.create({
      agents: [{ ...CODEX, nativeSessionId: "s-1" }],
    });
    const session = new ThreadUnderTest(before.hub, thread.id);
    session.post("go.");
    await session.settled();

    // As if Porta had stopped right after it sent the prompt.
    session.hub.stop();
    const file = join(lab.folder, "threads", thread.id, "events.jsonl");
    const lines = readFileSync(file, "utf8").split("\n");
    const sent = lines.findIndex((line) => line.includes('"status":"running"'));
    writeFileSync(file, `${lines.slice(0, sent + 1).join("\n")}\n`);

    const { hub } = await start();
    const after = new ThreadUnderTest(hub, thread.id);
    await after.settled();
    expect(after.transcript).toEqual(["You: go.", "Codex: Echo: go."]);
    expect(codex.started).toHaveLength(1);
  });
});

describe("an agent that finishes after Porta gave up on it", () => {
  it.each(["confirmed", "never confirmed"])(
    "still adds its answer when it %s the question",
    async (state) => {
      const thread = await startThread();
      const { startRun } = codex;
      codex.startRun = (request, listener) =>
        startRun.call(codex, request, (event) => {
          if (event.type !== "accepted" || state === "confirmed")
            listener(event);
        });
      codex.script = () => {
        throw new AdapterError("agent_unavailable", "Codex does not answer.");
      };
      await thread.ask("@codex go.");
      expect(thread.runs[0]).toMatchObject({
        status: "failed",
        error: { code: "agent_unavailable" },
      });

      const [session] = codex.sessions.values();
      Object.assign(session.turns[0], { status: "completed", answer: "Done." });
      session.revision += 1;
      await thread.hub.refresh(thread.id);
      expect(thread.runs[0].status).toBe("completed");
      expect(thread.runs[0].error).toBeUndefined();
      expect(thread.transcript).toEqual(["You: @codex go.", "Codex: Done."]);

      // The agent has the question in its session.
      codex.script = () => "Yes.";
      await thread.ask("@codex sure?");
      expect(codex.prompts[1]).not.toContain("@codex go.");
    },
  );
});

describe("a look-up that fails", () => {
  const COULD_NOT_ASK =
    "Porta could not ask Codex how this turn ended. Check what it did before you try again.";

  /** Works until it is stopped. */
  const work: AgentScript = async ({ write, signal }) => {
    write("I deleted half of");
    await new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject()),
    );
    return "";
  };

  /** Stops Porta in the middle of a turn. The agent goes on. */
  async function stopPorta(script: AgentScript = work) {
    const link = new CuttableLink(codex);
    const open = async () => (await lab.start({ local: [link] })).hub;
    const hub = await open();
    const { thread } = await hub.create({ agents: [CODEX] });
    const before = new ThreadUnderTest(hub, thread.id);
    codex.script = script;
    before.post("Clean up.");
    await before.waitFor(() =>
      expect(before.runs[0].nativeTurnId).toBeDefined(),
    );
    hub.stop();
    const start = async () => new ThreadUnderTest(await open(), thread.id);
    return { link, start };
  }

  /** Lets every look-up end like this. Returns how many there were. */
  function failLookUps(code: RunErrorCode, isFound = false): () => number {
    let count = 0;
    codex.recoverRun = ({ nativeSessionId, nativeTurnId }, listener) => {
      count += 1;
      const events: RunEvent[] = [
        { type: "session", nativeSessionId: nativeSessionId! },
        { type: "accepted", nativeTurnId: nativeTurnId! },
      ];
      const error = { code, message: "Start it, then try again." };
      queueMicrotask(() => {
        if (isFound) events.forEach(listener);
        listener({
          type: "finished",
          result: { status: "failed", text: "", error },
        });
      });
      return { cancel: async () => {}, respond: async () => {} };
    };
    return () => count;
  }

  const laterThan = (time: string) =>
    vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Date.parse(time)));

  /** As if somebody opened the thread again and again. */
  async function openOften(thread: ThreadUnderTest): Promise<void> {
    for (let times = 0; times < 5; times++) {
      await thread.hub.refresh(thread.id);
      await thread.settled();
    }
  }

  it.each<[RunErrorCode, RunErrorCode]>([
    ["agent_unavailable", "connection_lost"],
    ["session_busy", "connection_lost"],
    ["agent_error", "connection_lost"],
    ["connection_lost", "connection_lost"],
    ["environment_offline", "environment_offline"],
  ])("is not taken for the end of the turn (%s)", async (reason, code) => {
    const { start } = await stopPorta();
    failLookUps(reason);
    const thread = await start();
    await thread.settled();
    expect(thread.runs[0]).toMatchObject({
      status: "interrupted",
      error: { code, message: COULD_NOT_ASK },
    });
  });

  it("leaves an error to the turn when the agent has found it", async () => {
    const { start } = await stopPorta();
    failLookUps("agent_error", true);
    const thread = await start();
    await thread.settled();
    expect(thread.runs[0]).toMatchObject({
      status: "failed",
      error: { code: "agent_error" },
    });
  });

  it("is repeated once the agent is there, and not before", async () => {
    const { link, start } = await stopPorta();
    link.cut();
    const thread = await start();
    await thread.settled();
    expect(thread.runs[0].error?.message).toBe(COULD_NOT_ASK);
    const { seq } = thread.snapshot;
    await openOften(thread);
    expect(thread.snapshot.seq).toBe(seq);

    const { finishedAt } = thread.runs[0];
    await laterThan(finishedAt!);
    await codex.close(); // Its work was cut off, too.
    link.restore();
    await openOften(thread);
    expect(thread.runs[0]).toMatchObject({
      status: "interrupted",
      finishedAt, // The page sorts by it.
      error: {
        code: "unfinished",
        message:
          "Codex did not finish this turn. Check what it did before you try again.",
      },
    });
    expect(thread.transcript.at(-1)).toBe("Codex: I deleted half of");
    expect(codex.recovered).toHaveLength(1);
    expect(codex.started).toHaveLength(1);
  });

  /** A turn that Porta could not ask about, a while ago. */
  async function loseTurn(script?: AgentScript) {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { link, start } = await stopPorta(script);
    link.cut();
    const thread = await start();
    await thread.settled();
    const { finishedAt } = thread.runs[0];
    await laterThan(finishedAt!);
    return { link, thread, finishedAt };
  }

  it.each(["failed", "interrupted"])(
    "shows a new end when the turn has gone on and is %s then",
    async (status) => {
      const limit = gate();
      const { link, thread, finishedAt } = await loseTurn(async (context) => {
        await Promise.race([limit.opened, work(context)]);
        throw new Error("You have reached your limit.");
      });
      link.restore();
      await thread.hub.refresh(thread.id);
      expect(thread.runs[0].status).toBe("running");
      if (status === "failed") limit.open();
      else {
        vi.advanceTimersByTime(10_000);
        link.cut();
      }
      await thread.settled();
      expect(thread.runs[0].status).toBe(status);
      expect(thread.runs[0].finishedAt).not.toBe(finishedAt);
    },
  );

  it("keeps the end when the agent is slow to say how the turn went", async () => {
    const { link, thread, finishedAt } = await loseTurn();
    await codex.close(); // Its work was cut off, too.
    const { recoverRun } = codex;
    codex.recoverRun = (...args) => {
      vi.advanceTimersByTime(12_000);
      return recoverRun.apply(codex, args);
    };
    link.restore();
    await openOften(thread);
    expect(thread.runs[0]).toMatchObject({
      finishedAt,
      error: { code: "unfinished" },
    });
  });

  it("keeps the end when the agent does not say anything", async () => {
    const { link, thread, finishedAt } = await loseTurn();
    link.recoverRun = (_request, listener) => {
      const error = { code: "connection_lost", message: "Lost." } as const;
      setTimeout(() => {
        vi.advanceTimersByTime(60_000);
        const result = { status: "interrupted", text: "", error } as const;
        listener({ type: "finished", result });
      });
      return { cancel: async () => {}, respond: async () => {} };
    };
    link.restore();
    await thread.hub.refresh(thread.id);
    await thread.settled();
    expect(thread.runs[0]).toMatchObject({
      finishedAt,
      error: { code: "connection_lost" },
    });
  });

  it("shows a new end when the agent does not react to a Stop", async () => {
    const { link, thread, finishedAt } = await loseTurn();
    link.recoverRun = () => ({
      cancel: async () => {},
      respond: async () => {},
    });
    link.restore();
    await thread.hub.refresh(thread.id);
    await thread.hub.cancelRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(thread.runs[0].error?.code).toBe("stop_unconfirmed");
    expect(thread.runs[0].finishedAt).not.toBe(finishedAt);
  });

  it("keeps the end of a turn that still does not stop", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { link, start } = await stopPorta();
    const { recoverRun } = link;
    link.recoverRun = (...args) => ({
      ...recoverRun.apply(link, args),
      cancel: async () => {}, // It does not get through.
    });
    const before = await start();
    await before.hub.cancelRun(before.id, before.runs[0].id);
    await before.settled();
    const { finishedAt } = before.runs[0];
    before.hub.stop();
    await laterThan(finishedAt!);

    const thread = await start();
    await thread.waitFor(() =>
      expect(thread.snapshot.drafts[0]?.text).toBe("I deleted half of"),
    );
    vi.advanceTimersByTime(10_000);
    await thread.settled();
    expect(thread.runs[0]).toMatchObject({
      finishedAt,
      error: { code: "stop_unconfirmed" },
    });
  });

  it("is no news in the list of threads", async () => {
    const { link, start } = await stopPorta();
    link.cut();
    const thread = await start();
    await thread.settled();
    const { updatedAt } = thread.snapshot.thread;
    thread.hub.stop();
    await laterThan(updatedAt);
    const again = await start();
    await again.settled();
    expect(again.runs[0].error?.message).toBe(COULD_NOT_ASK);
    expect(again.snapshot.thread.updatedAt).toBe(updatedAt);
  });

  it("brings back a request that is still open", async () => {
    const { link, start } = await stopPorta(async ({ ask }) => {
      const options = [
        { id: "yes", intent: "allow" as const, label: "Allow once" },
      ];
      await ask({ id: "r1", kind: "command", title: "Allow this:", options });
      return "Removed it.";
    });
    link.cut();
    const thread = await start();
    await thread.settled();
    const [{ id }] = thread.snapshot.approvals;
    expect(thread.snapshot.approvals[0].status).toBe("expired");

    link.restore();
    await thread.hub.refresh(thread.id);
    await thread.waitFor(() =>
      expect(thread.snapshot.approvals).toMatchObject([
        { id, status: "pending" },
      ]),
    );
    await thread.hub.respond(thread.id, id, { optionId: "yes" });
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe("Codex: Removed it.");
  });

  it.each([false, true])(
    "is not repeated over and over (turn found: %s)",
    async (isFound) => {
      const { link, start } = await stopPorta();
      const lookUps = failLookUps("connection_lost", isFound);
      const thread = await start();
      await openOften(thread);
      expect(lookUps()).toBe(2); // At the start, and with the session there.
      const { seq } = thread.snapshot;
      await openOften(thread);
      expect(thread.snapshot.seq).toBe(seq);

      // Only an agent that was away in between can have something else to say.
      link.cut();
      await openOften(thread);
      expect(lookUps()).toBe(2);
      link.restore();
      await openOften(thread);
      expect(lookUps()).toBe(3);
    },
  );

  it("is repeated for a turn that Porta has joined and lost again", async () => {
    const { link, start } = await stopPorta();
    link.cut();
    const thread = await start();
    for (let times = 0; times < 2; times++) {
      await thread.settled();
      link.restore();
      await thread.hub.refresh(thread.id);
      await thread.waitFor(() =>
        expect(thread.snapshot.drafts[0]?.text).toBe("I deleted half of"),
      );
      link.cut(); // Nobody looks at the thread while the agent is away.
    }
    await thread.settled();
    expect(thread.runs[0].error?.message).toBe(COULD_NOT_ASK);
  });

  it("does not hide that the agent did not confirm its stop", async () => {
    const link = new CuttableLink(codex);
    const { hub } = await lab.start({ local: [link] });
    const { thread } = await hub.create({ agents: [CODEX] });
    const before = new ThreadUnderTest(hub, thread.id);
    const { startRun } = link;
    link.startRun = (...args) => ({
      ...startRun.apply(link, args),
      cancel: async () => {}, // It does not get through.
    });
    codex.script = work;
    before.post("Clean up.");
    await before.waitFor(() =>
      expect(before.runs[0].nativeTurnId).toBeDefined(),
    );
    await hub.cancelRun(thread.id, before.runs[0].id);
    await before.settled();
    const { error } = before.runs[0];
    expect(error?.code).toBe("stop_unconfirmed");
    hub.stop();

    link.cut();
    const again = await lab.start({ local: [link] });
    const after = new ThreadUnderTest(again.hub, thread.id);
    await openOften(after);
    expect(after.runs[0]).toMatchObject({ status: "interrupted", error });

    link.restore();
    await openOften(after);
    expect(after.runs[0].status).toBe("canceled");
    expect(after.runs[0].error).toBeUndefined();
  });

  it("is final when the conversation is gone", async () => {
    const { start } = await stopPorta();
    const lookUps = failLookUps("session_not_found");
    codex.sessions.clear();
    const thread = await start();
    await thread.settled();
    expect(thread.runs[0]).toMatchObject({
      status: "interrupted",
      error: {
        code: "session_not_found",
        message:
          "Porta cannot find out how this turn ended, because the conversation does not exist any more. Check what Codex did before you try again.",
      },
    });
    const { seq } = thread.snapshot;
    await openOften(thread);
    expect(thread.snapshot.seq).toBe(seq);
    expect(lookUps()).toBe(1);
  });

  it("is repeated when the conversation is there after all", async () => {
    const { recoverRun } = codex;
    const { start } = await stopPorta();
    failLookUps("session_not_found");
    const thread = await start();
    await thread.settled();
    expect(thread.runs[0].error?.code).toBe("session_not_found");

    codex.recoverRun = recoverRun;
    await thread.hub.refresh(thread.id);
    await thread.waitFor(() =>
      expect(thread.snapshot.drafts[0]?.text).toBe("I deleted half of"),
    );
  });
});

describe("losing the connection to one agent", () => {
  async function startWithRemote() {
    const remote = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
    const link = new CuttableLink(remote);
    const { hub, directory } = await lab.start({
      local: [codex],
      server: [link],
    });
    const { thread } = await hub.create({
      agents: [CODEX, { environmentId: "server", adapterId: "claude" }],
    });
    return {
      thread: new ThreadUnderTest(hub, thread.id),
      remote,
      link,
      directory,
    };
  }

  it("does not disturb the others", async () => {
    const { thread, remote, link } = await startWithRemote();
    const slow = gate();
    remote.script = async ({ write }) => {
      write("So far");
      await slow.opened;
      return "So far so good.";
    };
    thread.post("@claude go.");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    link.cut();
    await thread.settled();
    expect(thread.runs[0]).toMatchObject({
      status: "interrupted",
      error: { code: "connection_lost" },
    });
    expect(thread.message("So far").status).toBe("interrupted");

    await thread.ask("@codex please go on.");
    expect(thread.transcript.at(-1)).toMatch(/^Codex: Echo:/);
    slow.open();
  });

  it("completes the answer when the machine comes back", async () => {
    const { thread, remote, link, directory } = await startWithRemote();
    const slow = gate();
    remote.script = async ({ write }) => {
      write("So far");
      await slow.opened;
      return "So far so good.";
    };
    thread.post("@claude go.");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    link.cut();
    await thread.settled();
    slow.open();
    await thread.ask("@codex meanwhile.");

    link.restore();
    directory.announce("server");
    await thread.settled();
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("completed"));
    // The answer replaces its first part, where that was posted.
    expect(thread.transcript[1]).toBe("Claude Code: So far so good.");
    expect(thread.snapshot.messages[1].status).toBe("complete");
    expect(thread.runs[0].error).toBeUndefined();
    expect(remote.started).toHaveLength(1);
  });

  it("does not take half an answer for a whole one", async () => {
    const { thread, remote, link } = await startWithRemote();
    const slow = gate();
    remote.script = async ({ write }) => {
      write("So far");
      await slow.opened;
      return "So far so good.";
    };
    thread.post("@claude go.");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    link.cut();
    await thread.settled();
    link.restore();
    await thread.hub.refresh(thread.id);
    expect(thread.runs[0].status).not.toBe("completed");

    slow.open();
    await thread.waitFor(async () => {
      await thread.hub.refresh(thread.id);
      expect(thread.runs[0].status).toBe("completed");
    });
    expect(thread.transcript.at(-1)).toBe("Claude Code: So far so good.");
  });

  describe("when that also lost an answer of the human", () => {
    /** Says no to a request. Neither the answer nor its receipt arrives. */
    async function loseAnswer() {
      const { thread, remote, link, directory } = await startWithRemote();
      const end = gate();
      remote.script = async ({ ask }) => {
        void ask({
          id: "r1",
          kind: "command",
          title: "Allow this command:",
          options: [
            { id: "no", intent: "deny", label: "Deny" },
            { id: "yes", intent: "allow", label: "Allow once" },
          ],
        });
        await end.opened;
        return "Done.";
      };
      const { startRun } = link;
      link.startRun = (...args) => ({
        ...startRun.apply(link, args),
        respond: async () => {
          throw new AdapterError("connection_lost", "The connection was lost.");
        },
      });
      thread.post("@claude clean up.");
      await thread.waitFor(() => expect(thread.runs[0].status).toBe("waiting"));
      const [{ id }] = thread.snapshot.approvals;
      await expect(
        thread.hub.respond(thread.id, id, { optionId: "no" }),
      ).rejects.toMatchObject({ code: "connection_lost" });
      link.cut();
      await thread.settled();
      // As far as Porta knows.
      expect(thread.snapshot.approvals).toMatchObject([{ status: "denied" }]);
      const comeBack = () => {
        link.restore();
        directory.announce("server");
      };
      return { thread, link, id, end, comeBack };
    }

    it.each<[string, ApprovalResponse | undefined, string]>([
      ["took another one", { optionId: "yes" }, "allowed"],
      ["never got it", undefined, "expired"],
    ])("corrects that when the agent %s", async (_case, response, status) => {
      const { thread, link, id, end, comeBack } = await loseAnswer();
      const { recoverRun } = link;
      link.recoverRun = (request, listener) => {
        queueMicrotask(() =>
          listener({ type: "approval_closed", approvalId: "r1", response }),
        );
        return recoverRun.call(link, request, (event) => {
          if (event.type !== "approval") listener(event);
        });
      };
      comeBack();
      end.open();
      await thread.waitFor(() =>
        expect(thread.runs[0].status).toBe("completed"),
      );
      expect(thread.snapshot.approvals).toMatchObject([{ id, status }]);
      // The human said something else, if they said anything.
      expect(thread.snapshot.approvals[0].resolvedBy).toBeUndefined();
    });

    it("asks again when the agent still waits", async () => {
      const { thread, id, end, comeBack } = await loseAnswer();
      comeBack();
      await thread.waitFor(() =>
        expect(thread.snapshot.approvals).toMatchObject([
          { id, status: "pending" },
        ]),
      );
      await thread.hub.respond(thread.id, id, { optionId: "yes" });
      expect(thread.snapshot.approvals).toMatchObject([
        { id, status: "allowed", resolution: "Allow once" },
      ]);
      end.open();
      await thread.settled();
    });
  });

  it("finds a run that had not reported its session yet", async () => {
    const { thread, remote, link, directory } = await startWithRemote();
    const slow = gate();
    remote.script = async () => {
      await slow.opened;
      return "Here it is.";
    };
    // The program on the machine knows the run. The connection breaks at once.
    const { startRun, recoverRun } = link;
    link.startRun = (request, listener) =>
      startRun.call(link, request, (event) => {
        if (event.type === "finished") listener(event);
      });
    thread.post("@claude go.");
    await thread.waitFor(() => expect(remote.started).toHaveLength(1));
    link.cut();
    await thread.settled();
    expect(thread.runs[0].error?.code).toBe("connection_lost");

    link.recoverRun = ({ runId }, listener) => {
      expect(runId).toBe(thread.runs[0].id);
      const [nativeSessionId] = remote.sessions.keys();
      const { promptId } = remote.started[0];
      const request = { runId, nativeSessionId, promptId };
      return recoverRun.call(link, request, listener);
    };
    link.restore();
    directory.announce("server");
    slow.open();
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("completed"));
    expect(thread.transcript.at(-1)).toBe("Claude Code: Here it is.");
    expect(remote.started).toHaveLength(1);
  });

  it("joins the run again when it is still going", async () => {
    const { thread, remote, link, directory } = await startWithRemote();
    const slow = gate();
    remote.script = async ({ write }) => {
      write("So far");
      await slow.opened;
      return "So far so good.";
    };
    thread.post("@claude go.");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    link.cut();
    await thread.settled();
    link.restore();
    directory.announce("server");
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("running"));
    slow.open();
    await thread.settled();
    expect(thread.transcript).toEqual([
      "You: @claude go.",
      "Claude Code: So far so good.",
    ]);
    expect(remote.started).toHaveLength(1);
  });

  it("joins it also when the agent has left and come back meanwhile", async () => {
    const { thread, remote, link, directory } = await startWithRemote();
    const slow = gate();
    remote.script = async ({ write }) => {
      write("So far");
      await slow.opened;
      return "So far so good.";
    };
    thread.post("@claude go.");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    const nativeSessionId = sessionOf(thread, "claude");
    link.cut();
    await thread.settled();
    const { hub, id } = thread;
    await hub.removeParticipant(id, thread.participant("claude"));
    link.restore();
    directory.announce("server");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(thread.runs[0].status).toBe("interrupted");

    await hub.invite(id, {
      environmentId: "server",
      adapterId: "claude",
      nativeSessionId,
      share: { mode: "none" },
    });
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("running"));
    slow.open();
    await thread.settled();
    expect(thread.transcript).toEqual([
      "You: @claude go.",
      "Claude Code: So far so good.",
    ]);
  });

  it("sends nothing to a machine that is offline", async () => {
    const { thread, remote, link, directory } = await startWithRemote();
    link.cut();
    await thread.ask("@claude are you there?");
    expect(thread.runs[0]).toMatchObject({
      status: "failed",
      error: { code: "environment_offline" },
    });
    link.restore();
    directory.announce("server");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(remote.started).toEqual([]);

    thread.hub.retryRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(remote.started).toHaveLength(1);
    expect(remote.prompts[0]).toContain("are you there?");
  });

  it("stops looking once the agent's own session gave the answer", async () => {
    const { thread, remote, link, directory } = await startWithRemote();
    remote.script = async ({ signal }) => {
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject()),
      );
      return "";
    };
    thread.post("@claude go.");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    link.cut();
    await remote.close();
    await thread.waitFor(() =>
      expect([...remote.sessions.values()][0].turns[0].status).toBe(
        "interrupted",
      ),
    );
    link.restore();
    directory.announce("server");
    await thread.waitFor(() =>
      expect(thread.runs[0].error?.code).toBe("unfinished"),
    );
    const { seq } = thread.snapshot;
    directory.announce("server");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(thread.snapshot.seq).toBe(seq);
  });

  it("keeps an answer that comes in just as the human stops the agent", async () => {
    const { thread, remote, link, directory } = await startWithRemote();
    const slow = gate();
    remote.script = async () => {
      await slow.opened;
      return "Published.";
    };
    thread.post("@claude publish it.");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    link.cut();
    await thread.settled();
    slow.open();
    link.restore();
    // Porta has the answer, and looks at what the agent did before it.
    const { readSession } = link;
    const look = gate();
    const read = vi
      .spyOn(link, "readSession")
      .mockImplementation(async (...args) => {
        await look.opened;
        return readSession.apply(link, args);
      });
    directory.announce("server");
    await thread.waitFor(() => expect(read).toHaveBeenCalled());
    await thread.hub.cancelRun(thread.id, thread.runs[0].id);
    look.open();
    await thread.settled();
    expect(thread.runs[0].status).toBe("completed");
    expect(thread.runs[0].stopRequestedAt).toBeUndefined();
    expect(thread.transcript.at(-1)).toBe("Claude Code: Published.");
  });

  it("does not ask again for what the agent has finished after all", async () => {
    const { thread, remote, link } = await startWithRemote();
    const slow = gate();
    remote.script = async () => {
      await slow.opened;
      return "Published.";
    };
    thread.post("@claude publish it.");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    link.cut();
    await thread.settled();
    link.restore();
    const { id } = thread.hub.retryRun(thread.id, thread.runs[0].id);
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("running"));
    slow.open();
    await thread.settled();
    expect(remote.started).toHaveLength(1);
    expect(thread.transcript.slice(1)).toEqual(["Claude Code: Published."]);
    expect(thread.runs[1]).toMatchObject({
      status: "canceled",
      notice:
        "Claude Code has finished this after all, so Porta did not ask again.",
    });

    // Unless the human wants it nevertheless.
    thread.hub.retryRun(thread.id, id);
    await thread.settled();
    expect(remote.started).toHaveLength(2);
  });

  it("finds an answer that the look-up could not get", async () => {
    const { thread, remote, link } = await startWithRemote();
    const slow = gate();
    remote.script = async () => {
      await slow.opened;
      return "Done anyway.";
    };
    thread.post("@claude go.");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    link.cut();
    await thread.settled();
    slow.open();
    link.restore();
    // No announcement this time. Reading the session is enough.
    await thread.waitFor(() =>
      expect([...remote.sessions.values()][0].turns[0].status).toBe(
        "completed",
      ),
    );
    await thread.hub.refresh(thread.id);
    expect(thread.transcript.at(-1)).toBe("Claude Code: Done anyway.");
    expect(thread.runs[0].status).toBe("completed");
  });
});

describe("stopping a run", () => {
  it("keeps what the agent wrote so far", async () => {
    const thread = await startThread();
    codex.script = async ({ write, signal }) => {
      write("Half an ans");
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject()),
      );
      return "";
    };
    thread.post("@codex go.");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    await thread.hub.cancelRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(thread.runs[0].status).toBe("canceled");
    expect(thread.snapshot.messages.at(-1)).toMatchObject({
      text: "Half an ans",
      status: "interrupted",
    });
  });

  it("does not wait forever for an agent that ignores it", async () => {
    const thread = await startThread();
    codex.script = () => new Promise(() => {});
    thread.post("@codex go.");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    await thread.hub.cancelRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(thread.runs[0]).toMatchObject({
      status: "interrupted",
      error: {
        code: "stop_unconfirmed",
        message:
          "Codex did not confirm that it stopped. It may still be working, so check what it did before you ask again.",
      },
    });
  });

  it("still takes the answer of an agent that could not be stopped", async () => {
    const thread = await startThread();
    const slow = gate();
    const { startRun } = codex;
    codex.startRun = (...args) => ({
      ...startRun.apply(codex, args),
      cancel: async () => {},
    });
    codex.script = async ({ activity }) => {
      await slow.opened;
      activity("a1", { kind: "command", command: "make", status: "done" });
      return "Done anyway.";
    };
    thread.post("@codex go.");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    await thread.hub.cancelRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(thread.runs[0].error?.code).toBe("stop_unconfirmed");

    slow.open();
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("completed"));
    expect(thread.runs[0]).toMatchObject({ steps: 1 });
    expect(thread.runs[0].error).toBeUndefined();
    expect(thread.transcript.at(-1)).toBe("Codex: Done anyway.");
    expect(thread.hub.activity(thread.id, thread.runs[0].id)).toHaveLength(1);
  });

  it("does not let a late report take the agent back to an older session", async () => {
    const thread = await startThread();
    const { startRun } = codex;
    let report = () => {};
    codex.startRun = (request, listener) => {
      report = () => {
        listener({ type: "session", nativeSessionId: "old" });
        listener({ type: "accepted", nativeTurnId: "old-1" });
        const result = { status: "completed", text: "Late." } as const;
        listener({ type: "finished", result });
      };
      return { cancel: async () => {}, respond: async () => {} };
    };
    thread.post("@codex first.");
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("running"));
    await thread.hub.cancelRun(thread.id, thread.runs[0].id);
    await thread.settled();
    codex.startRun = startRun;
    await thread.ask("@codex second.");
    const sessionOf = () =>
      thread.snapshot.thread.participants[1].agent!.nativeSessionId;
    const session = sessionOf();
    expect(session).toBeDefined();

    report();
    expect(thread.runs[0]).toMatchObject({
      status: "completed",
      nativeTurnId: "old-1",
    });
    expect(sessionOf()).toBe(session);
  });

  it("says when it is asked to stop, before the agent has done so", async () => {
    const thread = await startThread();
    codex.script = () => new Promise(() => {});
    thread.post("@codex go.");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    expect(thread.runs[0].stopRequestedAt).toBeUndefined();
    await thread.hub.cancelRun(thread.id, thread.runs[0].id);
    expect(thread.runs[0].status).toBe("running");
    expect(thread.runs[0].stopRequestedAt).toBeDefined();
  });

  it("goes on after Porta was restarted", async () => {
    const before = await startThread();
    const { startRun } = codex;
    codex.startRun = (...args) => ({
      ...startRun.apply(codex, args),
      cancel: async () => {}, // It does not get through.
    });
    let stopped = false;
    codex.script = ({ signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => {
          stopped = true;
          reject(new Error("canceled"));
        }),
      );
    before.post("@codex go.");
    await before.waitFor(() =>
      expect(before.runs[0].nativeTurnId).toBeDefined(),
    );
    await before.hub.cancelRun(before.id, before.runs[0].id);
    expect(stopped).toBe(false);

    const after = await restart(before);
    await after.settled();
    expect(stopped).toBe(true);
    expect(after.runs[0].status).toBe("canceled");
    expect(codex.started).toHaveLength(1);
  });

  it("never sends a question that was canceled in time", async () => {
    const thread = await startThread();
    thread.post("@codex go.");
    await thread.hub.cancelRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(thread.runs[0].status).toBe("canceled");
    expect(codex.started).toEqual([]);
  });
});

describe("the data folder", () => {
  /** As on a computer where Porta runs for the first time. */
  const startWithoutFolder = async () => {
    const folder = join(lab.folder, "new");
    const { hub } = await lab.start({ local: [codex] }, folder);
    return { hub, folder };
  };

  it("is made when there is something to save, and not before", async () => {
    const { hub, folder } = await startWithoutFolder();
    expect(hub.list()).toEqual([]);
    expect(hub.search("tests")).toEqual([]);
    expect(existsSync(folder)).toBe(false);

    const { thread } = await hub.create({ agents: [CODEX] });
    expect(readdirSync(folder).sort()).toEqual(["server.lock", "threads"]);
    const { hub: second } = await startWithoutFolder();
    expect(() => second.list()).toThrow("Another Porta server is using");
    hub.stop();
    await vi.waitFor(() => expect(second.list()).toMatchObject([thread]));
  });

  it("belongs to the first server that saves something in it", async () => {
    const [{ hub: first }, { hub: second }] = [
      await startWithoutFolder(),
      await startWithoutFolder(),
    ];
    const { thread } = await first.create({ agents: [CODEX] });
    await expect(second.create({ agents: [CODEX] })).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining("Another Porta server is using"),
    });
    first.stop();
    await vi.waitFor(() => expect(second.list()).toMatchObject([thread]));
    await second.create({ agents: [CODEX] });
    expect(second.list()).toHaveLength(2);
  });

  it("belongs to one server at a time", async () => {
    const thread = await startThread();
    const { hub: second } = await start();
    expect(() => second.list()).toThrow("Another Porta server is using");
    thread.hub.stop();
    await thread.waitFor(() =>
      expect(second.list().map(({ id }) => id)).toEqual([thread.id]),
    );
  });

  it("is left alone by a server that is stopping", async () => {
    const thread = await startThread();
    const file = join(lab.folder, "threads", thread.id, "events.jsonl");
    const events = readFileSync(file, "utf8");
    codex.addSession({ id: "s-1" });
    const reading = gate();
    const { readSession } = codex;
    codex.readSession = async (...args) => {
      await reading.opened;
      return readSession.apply(codex, args);
    };
    const session = { ...CODEX, nativeSessionId: "s-1" };
    const requests = [
      thread.hub.invite(thread.id, { ...session, share: { mode: "none" } }),
      thread.hub.create({ agents: [session] }),
    ];
    thread.hub.stop();
    reading.open();
    const reason = { status: 503, message: "Porta is stopping." };
    const refused = { status: "rejected", reason };
    expect(await Promise.allSettled(requests)).toMatchObject([
      refused,
      refused,
    ]);
    expect(readFileSync(file, "utf8")).toBe(events);
    expect(readdirSync(join(lab.folder, "threads"))).toEqual([thread.id]);
  });

  it("can lack what an agent did in a turn", async () => {
    codex.script = ({ activity }) => {
      activity("1", { kind: "command", command: "ls", status: "done" });
      return "Done.";
    };
    const thread = await startThread();
    await thread.ask("@codex look around.");
    const [{ id }] = thread.runs;
    expect(thread.hub.activity(thread.id, id)).toHaveLength(1);
    rmSync(join(lab.folder, "threads", thread.id, "runs"), { recursive: true });
    expect(thread.hub.activity(thread.id, id)).toEqual([]);
  });

  it("keeps a damaged thread exactly as it is", async () => {
    const before = await startThread();
    await before.ask("@codex hello");
    before.hub.stop();
    const file = join(lab.folder, "threads", before.id, "events.jsonl");
    const lines = readFileSync(file, "utf8").split("\n");
    lines.splice(3, 1);
    const damaged = lines.join("\n");
    writeFileSync(file, damaged);

    const { hub } = await start();
    const advice = `Repair this file, or move the folder ${before.id} to another place.`;
    expect(hub.list()).toMatchObject([
      { id: before.id, damaged: expect.stringContaining(advice) },
    ]);
    expect(() => hub.snapshot(before.id, 10)).toThrow("is damaged at line 4");
    expect(() => hub.delete(before.id)).toThrow("is damaged at line 4");
    expect(readFileSync(file, "utf8")).toBe(damaged);
  });

  it("drops a line that a crash cut off, because nobody has seen it", async () => {
    const before = await startThread();
    await before.ask("@codex hello");
    const { messages, seq } = before.snapshot;
    before.hub.stop();
    const file = join(lab.folder, "threads", before.id, "events.jsonl");
    appendFileSync(file, `{"type":"message.saved","seq":${seq + 1},"mess`);

    const { hub } = await start();
    const after = new ThreadUnderTest(hub, before.id);
    expect(after.snapshot.messages).toEqual(messages);
    await after.ask("@codex again");
    after.hub.stop();
    const { hub: third } = await start();
    expect(new ThreadUnderTest(third, before.id).transcript).toHaveLength(4);
  });

  it("keeps a change as a whole or not at all", async () => {
    const before = await startThread();
    codex.script = () => "The answer.";
    await before.ask("@codex hello");
    before.hub.stop();
    const file = join(lab.folder, "threads", before.id, "events.jsonl");
    const text = readFileSync(file, "utf8");
    // The answer is on disk, but not that its run has ended.
    const closing = text.indexOf(
      '{"type":"run.saved"',
      text.indexOf("The ans"),
    );
    writeFileSync(file, text.slice(0, closing));

    const after = await restart(before);
    await after.settled();
    expect(after.transcript).toEqual([
      "You: @codex hello",
      "Codex: The answer.",
    ]);
    expect(after.runs).toMatchObject([{ status: "completed" }]);
    expect(codex.started).toHaveLength(1);
  });

  it("ignores folders that are not threads", async () => {
    mkdirSync(join(lab.folder, "threads", "notes"), { recursive: true });
    mkdirSync(join(lab.folder, "threads", "th_0123456789abcdef"), {
      recursive: true,
    });
    const { hub } = await start();
    expect(hub.list()).toEqual([]);
    expect(readdirSync(join(lab.folder, "threads"))).toHaveLength(2);
  });

  it("is removed from disk together with a deleted thread", async () => {
    const thread = await startThread();
    thread.hub.delete(thread.id);
    expect(existsSync(join(lab.folder, "threads", thread.id))).toBe(false);
  });
});
