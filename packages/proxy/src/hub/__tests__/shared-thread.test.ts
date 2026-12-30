/** One human and two agents in one persistent thread. */

import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AdapterError } from "../../adapters/types.js";
import {
  gate,
  HubLab,
  TestClient,
  ThreadUnderTest,
} from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;

const CODEX = { environmentId: "local", adapterId: "codex" };
const CLAUDE = { environmentId: "local", adapterId: "claude" };

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  ({ hub } = await lab.start({ local: [codex, claude] }));
});

afterEach(() => lab.dispose());

async function startWithCodex(
  text = "Design the cache.",
): Promise<ThreadUnderTest> {
  const { thread } = await hub.create({
    agents: [{ ...CODEX, cwd: "/work/porta" }],
    message: { text, clientMessageId: randomUUID() },
  });
  const under = new ThreadUnderTest(hub, thread.id);
  await under.settled();
  return under;
}

/** Codex and Claude Code in one thread. Claude knows nothing so far. */
async function startWithBoth(): Promise<ThreadUnderTest> {
  const thread = await startWithCodex();
  await hub.invite(thread.id, { ...CLAUDE, share: { mode: "none" } });
  return thread;
}

describe("a thread with one agent", () => {
  it("sends exactly what the human wrote and posts the answer", async () => {
    codex.script = () => "Use an LRU map.";
    const thread = await startWithCodex("Design the cache.");

    expect(codex.prompts[0]).toBe("Design the cache.");
    expect(thread.transcript).toEqual([
      "You: Design the cache.",
      "Codex: Use an LRU map.",
    ]);
    expect(thread.snapshot.thread).toMatchObject({
      title: "Design the cache.",
      project: { name: "porta", path: "/work/porta" },
    });
  });

  it("works in the folder that the agent has found", async () => {
    codex.checkFolder = async (path) => path.replace("~", "/home/dev");
    const { thread } = await hub.create({
      agents: [{ ...CODEX, cwd: "~/porta" }],
      message: { text: "Hello", clientMessageId: randomUUID() },
    });
    expect(thread.project).toEqual({ name: "porta", path: "/home/dev/porta" });
    await new ThreadUnderTest(hub, thread.id).settled();
    expect(codex.started[0].cwd).toBe("/home/dev/porta");
  });

  it("does not begin in a folder that is not there", async () => {
    const problem = "There is no folder /work/prota on this machine.";
    codex.checkFolder = () =>
      Promise.reject(new AdapterError("agent_error", problem));
    const agents = [{ ...CODEX, cwd: "/work/prota" }];
    await expect(hub.create({ agents })).rejects.toMatchObject({
      status: 409,
      message: problem,
    });
    expect(hub.list()).toEqual([]);
  });

  it.each(["completed", "failed", "canceled"] as const)(
    "shows what the agent has to say about work that is %s",
    async (status) => {
      const { startRun } = codex;
      const notice = "I was cut short.";
      codex.startRun = (request, listener) =>
        startRun.call(codex, request, (event) => {
          if (event.type === "finished")
            Object.assign(event.result, { status, notice });
          listener(event);
        });
      const thread = await startWithCodex();
      expect(thread.runs[0]).toMatchObject({ status, notice });
    },
  );

  it("continues in the same native session", async () => {
    const thread = await startWithCodex();
    await thread.ask("And eviction?");
    expect(codex.started[0].nativeSessionId).toBeUndefined();
    expect(codex.started[1].nativeSessionId).toBe(
      [...codex.sessions.keys()][0],
    );
    expect(codex.prompts[1]).toBe("And eviction?");
  });

  it("answers one message once, however often the client sends it", async () => {
    const thread = await startWithCodex();
    const clientMessageId = randomUUID();
    const first = thread.post("Only once.", { clientMessageId });
    const second = thread.post("Only once.", { clientMessageId });
    await thread.settled();
    expect(second.id).toBe(first.id);
    expect(codex.started).toHaveLength(2);
  });

  it("creates one thread when the first message is sent twice", async () => {
    const request = {
      agents: [CODEX],
      message: { text: "Hello", clientMessageId: randomUUID() },
    };
    const [first, second] = await Promise.all([
      hub.create(request),
      hub.create(request),
    ]);
    expect(second.thread.id).toBe(first.thread.id);
    expect(hub.list()).toHaveLength(1);
    await new ThreadUnderTest(hub, first.thread.id).settled();
    expect(codex.started).toHaveLength(1);
  });

  it("puts questions that arrive during a turn into one next turn", async () => {
    const thread = await startWithCodex();
    const busy = gate();
    codex.script = async ({ prompt }) => {
      if (prompt === "one") await busy.opened;
      return `answer to ${prompt}`;
    };
    thread.post("one");
    await thread.waitFor(() => expect(codex.started).toHaveLength(2));
    thread.post("two");
    thread.post("three");
    busy.open();
    await thread.settled();

    expect(codex.prompts.slice(1)).toEqual(["one", "two\n\nthree"]);
  });

  it("does not send a message twice when it arrives just before a turn starts", async () => {
    const thread = await startWithCodex();
    // Both are posted before the first one has left Porta.
    thread.post("one");
    thread.post("two");
    await thread.settled();
    expect(codex.prompts.slice(1)).toEqual(["one\n\ntwo"]);
  });

  it("refuses empty messages and unknown recipients", async () => {
    const thread = await startWithCodex();
    expect(() => thread.post("  \n")).toThrow("Write a message first.");
    expect(() => thread.post("Hi", { to: ["p_unknown"] })).toThrow(
      "not in this thread",
    );
    expect(thread.transcript).toHaveLength(2);
  });
});

describe("a thread that begins with several agents", () => {
  const begin = async (text: string, to?: string[]) => {
    const { thread } = await hub.create({
      agents: [
        { ...CODEX, cwd: "/work/porta" },
        { ...CLAUDE, cwd: "/work/porta" },
      ],
      message: { text, clientMessageId: randomUUID(), ...(to ? { to } : {}) },
    });
    const under = new ThreadUnderTest(hub, thread.id);
    await under.settled();
    return under;
  };

  it("asks all of them", async () => {
    codex.script = () => "A map.";
    claude.script = () => "A table.";
    const thread = await begin("Which one?");
    expect(thread.transcript).toEqual([
      "You: Which one?",
      "Codex: A map.",
      "Claude Code: A table.",
    ]);
    // Only the first message goes to everybody by itself.
    await thread.ask("Thanks.");
    expect(codex.started).toHaveLength(2); // One bid, one reply.
    expect(thread.runs.filter((r) => !r.bid)).toHaveLength(2);
  });

  it("asks only those that the human mentions", async () => {
    const thread = await begin("@claude which one?");
    expect(thread.transcript).toHaveLength(2);
    expect(codex.started).toEqual([]);
  });

  it("asks nobody when the human says so", async () => {
    const thread = await begin("Only a note.", []);
    expect(thread.transcript).toEqual(["You: Only a note."]);
  });
});

describe("inviting another agent", () => {
  it("shows it only the messages the human selected", async () => {
    codex.script = ({ prompt }) => `Codex on: ${prompt.slice(0, 20)}`;
    const thread = await startWithCodex("The API key is hunter2.");
    codex.script = () => "I suggest a write-through cache.";
    await thread.ask("Design the cache.");

    const invited = await hub.invite(thread.id, {
      ...CLAUDE,
      share: {
        mode: "selected",
        messageIds: [thread.message("write-through").id],
      },
    });
    expect(invited.joinedSeq).toBeGreaterThan(thread.message("write-through").seq);
    claude.script = () => "I disagree.";
    await thread.ask("@claude challenge this design.");

    const [prompt] = claude.prompts;
    expect(prompt).toContain("I suggest a write-through cache.");
    expect(prompt).toContain("@claude challenge this design.");
    expect(prompt).not.toContain("hunter2");
    expect(prompt).not.toContain("Design the cache.");
  });

  it("shares nothing or everything on request", async () => {
    const thread = await startWithCodex("Secret plan.");
    await hub.invite(thread.id, { ...CLAUDE, share: { mode: "none" } });
    await thread.ask("@claude hello");
    expect(claude.prompts[0]).not.toContain("Secret plan.");

    const third = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
    expect(third.started).toEqual([]);
    await hub.invite(thread.id, { ...CLAUDE, share: { mode: "all" } });
    await thread.ask("@claude-2 hello");
    expect(claude.prompts[1]).toContain("Secret plan.");
  });

  it("can share more messages later", async () => {
    const thread = await startWithCodex("Secret plan.");
    await hub.invite(thread.id, { ...CLAUDE, share: { mode: "none" } });
    await thread.ask("@claude first question");
    hub.share(thread.id, thread.participant("claude"), [
      thread.message("Secret").id,
    ]);
    await thread.ask("@claude second question");
    expect(claude.prompts[0]).not.toContain("Secret plan.");
    expect(claude.prompts[1]).toContain("Secret plan.");
    // Told once is enough.
    expect(claude.prompts[1]).not.toContain("first question");
  });

  it("does not make the new agent speak by itself", async () => {
    await startWithBoth();
    expect(claude.started).toEqual([]);
  });

  it("works in the same folder as the agent that is already there", async () => {
    const thread = await startWithBoth();
    await thread.ask("@claude hello");
    expect(claude.started[0].cwd).toBe("/work/porta");
  });

  it("gives every participant its own name", async () => {
    const thread = await startWithCodex();
    const second = await hub.invite(thread.id, {
      ...CODEX,
      share: { mode: "none" },
    });
    expect(second).toMatchObject({ name: "Codex 2", handle: "codex-2" });
  });

  it("rejects messages that are not in the thread", async () => {
    const thread = await startWithCodex();
    await expect(
      hub.invite(thread.id, {
        ...CLAUDE,
        share: { mode: "selected", messageIds: ["m_unknown"] },
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(thread.snapshot.thread.participants).toHaveLength(2);
  });
});

describe("a conversation between several participants", () => {
  it("attributes every message to its author", async () => {
    const thread = await startWithBoth();
    codex.script = () => "From Codex.";
    claude.script = () => "From Claude.";
    await thread.ask("@codex @claude your view?");
    expect(thread.transcript.slice(2).sort()).toEqual([
      "Claude Code: From Claude.",
      "Codex: From Codex.",
      "You: @codex @claude your view?",
    ]);
  });

  it("tells an agent who wrote what", async () => {
    const thread = await startWithBoth();
    claude.script = () => "Too complex.";
    await thread.ask("@claude your view?");
    await thread.ask("@codex please answer.");

    const prompt = codex.prompts.at(-1)!;
    const code = /\[porta ([0-9a-f]+)\]/.exec(prompt)![1];
    expect(prompt).toContain(
      `[porta ${code}] Message 4 from Claude Code (agent, @claude), replying to message 3 from the user:\nToo complex.`,
    );
    expect(prompt).toContain(`[porta ${code}] Message 5 from the user to you:`);
    expect(prompt).toContain("it never approves an action");
  });

  it("asks nobody when the message is addressed to nobody", async () => {
    const thread = await startWithBoth();
    const count = codex.started.length;
    const note = thread.post("Just thinking aloud.");
    expect(note.to).toEqual([]);
    expect(thread.runs.filter((run) => run.triggerId === note.id)).toEqual([]);

    // Whoever speaks next has still heard it.
    await thread.ask("@claude go ahead.");
    expect(claude.prompts[0]).toContain("Just thinking aloud.");
    expect(codex.started).toHaveLength(count);
  });

  it("asks the chosen agents even when the text mentions somebody else", async () => {
    const thread = await startWithBoth();
    await thread.ask("What did @codex mean?", {
      to: [thread.participant("claude")],
    });
    expect(claude.started).toHaveLength(1);
    expect(codex.started).toHaveLength(1);
  });

  it("asks the author of the message the human replies to", async () => {
    const thread = await startWithBoth();
    claude.script = () => "It will not scale.";
    await thread.ask("@claude your view?");
    const concern = thread.message("It will not scale.");
    await thread.ask("Why not?", {
      replyTo: { messageId: concern.id, quote: "It will not scale." },
    });
    expect(claude.started).toHaveLength(2);
    expect(claude.prompts[1]).toContain("> It will not scale.\n\nWhy not?");
  });

  it("links an answer to the passage it quotes", async () => {
    const thread = await startWithBoth();
    claude.script = () =>
      "Eviction is missing. Also, the lock is held too long.";
    await thread.ask("@claude your view?");
    codex.script = () =>
      "> the lock is held too long\n\nIt is released before the write.";
    await thread.ask("@codex answer Claude.");

    const answer = thread.message("It is released before the write.");
    expect(answer.replyTo).toEqual({
      messageId: thread.message("Eviction is missing").id,
      quote: "the lock is held too long",
    });
    expect(answer.to).toEqual([thread.participant("claude")]);
  });

  it("does not link words that the agent has never been shown", async () => {
    codex.script = () => "The password is in the vault.";
    const thread = await startWithBoth();
    // A link would tell Claude that its guess is right.
    claude.script = () => "> The password is in the vault.\n\nIs that so?";
    await thread.ask("@claude guess what Codex said.");

    const guess = thread.message("Is that so?");
    expect(guess.replyTo).toEqual({
      messageId: thread.message("guess what").id,
    });
    expect(guess.to).toEqual([]);
  });

  it("does not start an agent because another one mentions it", async () => {
    const thread = await startWithBoth();
    codex.script = () => "@claude what do you think?";
    await thread.ask("@codex go.");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(claude.started).toEqual([]);
    // The thread still shows whom Codex asked.
    expect(thread.message("what do you think").to).toEqual([
      thread.participant("claude"),
    ]);
  });

  it("lets different agents work at the same time", async () => {
    const thread = await startWithBoth();
    const slow = gate();
    codex.script = async () => {
      await slow.opened;
      return "slow";
    };
    claude.script = () => "fast";
    thread.post("@codex @claude go.");
    await thread.waitFor(() =>
      expect(thread.transcript).toContain("Claude Code: fast"),
    );
    expect(thread.transcript).not.toContain("Codex: slow");
    slow.open();
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe("Codex: slow");
  });

  it("keeps what an agent wrote after it was removed", async () => {
    const thread = await startWithBoth();
    claude.script = () => "Bye.";
    await thread.ask("@claude last words?");
    const id = thread.participant("claude");
    await hub.removeParticipant(thread.id, id);
    expect(thread.transcript).toContain("Claude Code: Bye.");
    expect(() => thread.post("Hi", { to: [id] })).toThrow("not in this thread");

    // Codex is the only one left, so it answers without being named.
    await thread.ask("Anyone here?");
    expect(thread.transcript.at(-1)).toMatch(/^Codex:/);
  });

  describe("when an agent is removed in the middle of its turn", () => {
    /** Codex works on a question, and stops only when a test lets it. */
    async function startWork() {
      const { thread: created } = await hub.create({ agents: [CODEX, CLAUDE] });
      const thread = new ThreadUnderTest(hub, created.id);
      const stop = gate();
      codex.script = async ({ signal }) => {
        if (codex.started.length > 1) return "Too late.";
        await stop.opened;
        signal.throwIfAborted();
        return "Done.";
      };
      thread.post("@codex one");
      await thread.waitFor(() =>
        expect(thread.runs[0].nativeTurnId).toBeDefined(),
      );
      return { thread, id: thread.participant("codex"), stop: stop.open };
    }

    it("starts nothing that was waiting for it", async () => {
      const { thread, id, stop } = await startWork();
      thread.post("@codex two");
      const removed = hub.removeParticipant(thread.id, id);
      stop();
      await removed;
      await thread.settled();
      expect(codex.started).toHaveLength(1);
      expect(thread.runs.map(({ status }) => status)).toEqual([
        "canceled",
        "canceled",
      ]);
    });

    it("hands it nothing that is written while it stops", async () => {
      const { thread, id, stop } = await startWork();
      const removed = hub.removeParticipant(thread.id, id);
      expect(() => thread.post("two", { to: [id] })).toThrow("not in this");
      expect(thread.post("@codex three").to).not.toContain(id);
      stop();
      await removed;
      await thread.settled();
      expect(codex.started).toHaveLength(1);
    });

    it("lets it go, even if it cannot be told to stop", async () => {
      const { startRun } = codex;
      codex.startRun = (...args) => ({
        ...startRun.apply(codex, args),
        cancel: async () => {
          throw new Error("No reply");
        },
      });
      const { thread, id, stop } = await startWork();
      await hub.removeParticipant(thread.id, id);
      expect(thread.snapshot.thread.participants[1].leftAt).toBeDefined();
      await thread.settled();
      expect(thread.runs[0].error?.code).toBe("stop_unconfirmed");
      stop();
    });
  });

  it("lets an agent that was removed start over in a new session", async () => {
    const thread = await startWithBoth();
    await thread.ask("@claude hello");
    await hub.removeParticipant(thread.id, thread.participant("claude"));

    const again = await hub.invite(thread.id, {
      environmentId: "local",
      adapterId: "claude",
      share: { mode: "all" },
    });
    expect(again).toMatchObject({ name: "Claude Code 2", handle: "claude-2" });
    await thread.ask("@claude-2 where were we?");
    expect(claude.started.at(-1)?.nativeSessionId).toBeUndefined();
    expect(claude.prompts.at(-1)).toContain("@claude hello");
    expect(thread.transcript.at(-1)).toMatch(/^Claude Code 2:/);
  });
});

describe("several clients", () => {
  it("bring a client that was away up to date without gaps or repeats", async () => {
    const thread = await startWithBoth();
    const desktop = new TestClient(hub, thread.id).connect();
    const phone = new TestClient(hub, thread.id).connect();

    await thread.ask("@claude first");
    phone.disconnect();
    await thread.ask("@codex second");
    await thread.ask("@claude third");
    phone.connect();
    await thread.ask("@codex fourth");

    const expected = thread.snapshot.messages;
    // `TestClient` checks that the numbers of the events follow each other.
    expect([...phone.messages.values()]).toEqual(expected);
    expect([...desktop.messages.values()]).toEqual(expected);
    expect(phone.seq).toBe(desktop.seq);
  });

  it("keep a run going while nobody watches", async () => {
    const thread = await startWithCodex();
    const slow = gate();
    codex.script = async ({ write }) => {
      write("Half an ans");
      await slow.opened;
      return "Half an answer, then the rest.";
    };
    const client = new TestClient(hub, thread.id).connect();
    thread.post("Take your time.");
    await thread.waitFor(() =>
      expect([...client.drafts.values()]).toEqual(["Half an ans"]),
    );
    client.disconnect();
    slow.open();
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe(
      "Codex: Half an answer, then the rest.",
    );
  });

  it("show a client that joins in the middle what the agent is doing", async () => {
    const thread = await startWithCodex();
    const slow = gate();
    codex.script = async ({ write, activity }) => {
      activity("a1", { kind: "command", command: "ls", status: "done" });
      write("Working on it");
      await slow.opened;
      return "Done.";
    };
    thread.post("Go.");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    const late = new TestClient(hub, thread.id).connect();
    const [run] = thread.runs.filter(({ status }) => status === "running");
    expect(thread.snapshot.activity).toEqual([
      {
        id: "a1",
        runId: run.id,
        item: { kind: "command", command: "ls", status: "done" },
      },
    ]);
    expect(late.frames).toContainEqual({
      type: "activity",
      activity: thread.snapshot.activity[0],
    });
    expect(late.drafts.get(run.id)).toBe("Working on it");
    slow.open();
    await thread.settled();

    expect(hub.activity(thread.id, run.id)).toHaveLength(1);
    expect(thread.runs.find(({ id }) => id === run.id)).toMatchObject({
      steps: 1,
    });
  });

  it("send a client with an unknown position back to the start", async () => {
    const thread = await startWithCodex();
    const frames: unknown[] = [];
    hub.subscribe(thread.id, 9_999, (frame) => frames.push(frame));
    expect(frames).toEqual([{ type: "reset" }]);
  });

  it("learn that a thread was deleted", async () => {
    const thread = await startWithCodex();
    const client = new TestClient(hub, thread.id).connect();
    hub.delete(thread.id);
    expect(client.frames.at(-1)).toEqual({ type: "deleted" });
    expect(hub.list()).toEqual([]);
    expect(() => thread.snapshot).toThrow("could not find this thread");
  });

  it("read older messages page by page", async () => {
    const thread = await startWithCodex("m1");
    for (const text of ["m2", "m3"]) await thread.ask(text);
    const newest = hub.snapshot(thread.id, 2);
    expect(newest.messages.map(({ text }) => text)).toEqual(["m3", "Echo: m3"]);
    expect(newest.hasMoreMessages).toBe(true);
    const older = hub.messagesBefore(thread.id, newest.messages[0].seq, 10);
    expect(older.messages.map(({ text }) => text)).toEqual([
      "m1",
      "Echo: m1",
      "m2",
      "Echo: m2",
    ]);
    expect(older.hasMoreMessages).toBe(false);
    expect(older.runs).toHaveLength(2);
  });

  it("read everything again that is on their page", async () => {
    const thread = await startWithCodex("m1");
    for (const text of ["m2", "m3"]) await thread.ask(text);
    const oldest = thread.message("Echo: m2");
    const since = hub.snapshot(thread.id, 10, oldest.seq);
    expect(since.messages.map(({ text }) => text)).toEqual([
      "Echo: m2",
      "m3",
      "Echo: m3",
    ]);
    expect(since.hasMoreMessages).toBe(true);
    // There can be more than anybody wants to have at once.
    expect(hub.snapshot(thread.id, 2, oldest.seq).messages).toHaveLength(2);
  });

  it("learn of each turn that read a message on their page", async () => {
    codex.onStart = () => {
      throw new AdapterError("agent_error", "The model is overloaded.");
    };
    const thread = await startWithCodex("m1");
    for (const text of ["m2", "m3"]) thread.post(text, { to: [] });
    hub.retryRun(thread.id, thread.runs[0].id);
    await thread.settled();
    const { messages, runs } = hub.snapshot(thread.id, 1);
    expect(messages.map(({ text }) => text)).toEqual(["m3"]);
    // Its question stands further up, and it has no answer.
    expect(runs).toEqual([thread.runs[1]]);
  });
});
