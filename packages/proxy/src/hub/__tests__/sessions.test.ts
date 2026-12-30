/** Threads that continue sessions which were made outside Porta. */

import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { RunEmitter } from "../../adapters/run-emitter.js";
import { AdapterError } from "../../adapters/types.js";
import type { InviteRequest, ThreadEvent } from "../../contract/index.js";
import { gate, HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";
import { ThreadStore } from "../thread-store.js";

let lab: HubLab;
let hub: ThreadHub;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
let remoteCodex: ScriptedAdapter;

const SESSION = {
  environmentId: "local",
  adapterId: "codex",
  nativeSessionId: "s-1",
};

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  remoteCodex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  ({ hub } = await lab.start({
    local: [codex, claude],
    server: [remoteCodex],
  }));
  codex.addSession({
    id: "s-1",
    title: "Cache design",
    cwd: "/work/porta",
    turns: [
      { prompt: "Design the cache.", answer: "Use an LRU map." },
      { prompt: "How large?", answer: "100 MB." },
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
  lab.dispose();
});

async function open(session = SESSION): Promise<ThreadUnderTest> {
  const { thread } = await hub.create({ agents: [session] });
  return new ThreadUnderTest(hub, thread.id);
}

describe("opening a session", () => {
  it("brings its history into the thread", async () => {
    const thread = await open();
    expect(thread.transcript).toEqual([
      "You: Design the cache.",
      "Codex: Use an LRU map.",
      "You: How large?",
      "Codex: 100 MB.",
    ]);
    expect(thread.snapshot.thread).toMatchObject({
      title: "Cache design",
      project: { name: "porta", path: "/work/porta" },
    });
  });

  it("invites with the thread's history across pages but not a private native session", async () => {
    const thread = await open();
    codex.script = () => "Use a time limit.";
    await thread.ask("Public question about expiry.");
    expect(hub.snapshot(thread.id, 1).hasMoreMessages).toBe(true);
    const invited = await hub.invite(thread.id, {
      environmentId: "local",
      adapterId: "claude",
      share: { mode: "thread" },
    });
    expect(invited.agent?.nativeSessionId).toBeUndefined();
    for (const message of thread.snapshot.messages)
      expect(message.audience.includes(invited.id)).toBe(!message.native);
    await thread.ask("@claude review the proposal.");
    expect(claude.prompts[0]).toContain("Public question about expiry.");
    expect(claude.prompts[0]).toContain("Use a time limit.");
    expect(claude.prompts[0]).not.toContain("Design the cache.");
    expect(claude.prompts[0]).not.toContain("Use an LRU map.");
  });

  it("uses the agent's usual access for a session opened from the list", async () => {
    codex.capabilities.accessLevels.reverse(); // edit, then ask
    const thread = await open();
    expect(thread.snapshot.thread.participants[1].agent?.access).toBe("edit");
    await thread.ask("Please check it.");
    expect(codex.started[0].access).toBe("edit");
  });

  it("does not silently take Full access from the first option", async () => {
    codex.capabilities.accessLevels.unshift({
      level: "full",
      name: "Full access",
      description: "",
    });
    const thread = await open();
    expect(thread.snapshot.thread.participants[1].agent?.access).toBe("ask");
  });

  it("starts together without importing the invited session or losing the first question", async () => {
    codex.script = () => "One.";
    claude.script = () => "Two.";
    const { thread } = await hub.create({
      agents: [{ environmentId: "local", adapterId: "claude" }, SESSION],
      message: { text: "Both?", clientMessageId: "first" },
    });
    const view = new ThreadUnderTest(hub, thread.id);
    await view.settled();
    expect(view.message("Both?").to).toHaveLength(2);
    expect(view.transcript).toHaveLength(3);
    expect(view.transcript).toContain("Codex: One.");
    expect(view.transcript).toContain("Claude Code: Two.");
    expect(codex.started[0].nativeSessionId).toBe("s-1");
    expect(claude.prompts[0]).not.toContain("Design the cache.");
    codex.addTurn("s-1", "Later", "OK");
    await view.ask("@codex check again");
    expect(view.transcript).toContain("You: Later");
    expect(view.transcript).not.toContain("You: Design the cache.");
  });

  it("does not send the agent its own history again", async () => {
    const thread = await open();
    await thread.ask("And eviction?");
    expect(codex.started[0]).toMatchObject({
      nativeSessionId: "s-1",
      prompt: "And eviction?",
    });
  });

  it("keeps the time of the last message, because opening it is not news", async () => {
    const updatedAt = "2026-01-02T03:04:05.000Z";
    codex.addSession({
      id: "s-old",
      updatedAt,
      turns: [{ prompt: "Hello.", answer: "Hi." }],
    });
    const thread = await open({ ...SESSION, nativeSessionId: "s-old" });
    expect(thread.snapshot.thread.updatedAt).toBe(updatedAt);

    await thread.ask("Still there?");
    expect(thread.snapshot.thread.updatedAt > updatedAt).toBe(true);
  });

  it("returns the same thread every time, from every device", async () => {
    const [first, second] = await Promise.all([
      hub.create({ agents: [SESSION] }),
      hub.create({ agents: [SESSION] }),
    ]);
    expect([first.created, second.created]).toEqual([true, false]);
    expect(second.thread.id).toBe(first.thread.id);
    expect(hub.threadFor(SESSION)).toBe(first.thread.id);
  });

  it("adds a first message to the thread that the session already has", async () => {
    const thread = await open();
    const message = { text: "And how old?", clientMessageId: "c-1" };
    const again = await hub.create({ agents: [SESSION], message });
    expect(again.created).toBe(false);
    expect(again.thread.id).toBe(thread.id);
    await thread.settled();
    expect(thread.transcript.slice(4)).toEqual([
      "You: And how old?",
      "Codex: Echo: And how old?",
    ]);
  });

  it("takes over the newest 200 turns, and later only new ones", async () => {
    const turns = Array.from({ length: 250 }, (_, i) => ({
      prompt: `q${i}`,
      answer: `a${i}`,
    }));
    codex.addSession({ id: "s-2", turns });
    const thread = await open({ ...SESSION, nativeSessionId: "s-2" });
    expect(thread.transcript).toHaveLength(400);
    expect(thread.transcript[0]).toBe("You: q50");

    codex.addTurn("s-2", "From the desktop.", "Seen.");
    await hub.refresh(thread.id);
    expect(thread.transcript).toHaveLength(402);
    expect(thread.transcript.at(-1)).toBe("Codex: Seen.");
  });

  it("tells sessions with the same ID on different machines apart", async () => {
    const remote = { ...SESSION, environmentId: "server" };
    remoteCodex.addSession({
      id: "s-1",
      title: "Something else",
      cwd: "/srv/porta",
      turns: [{ prompt: "Fix the build.", answer: "Fixed." }],
    });
    const local = await open();
    const other = await open(remote);
    expect(other.id).not.toBe(local.id);
    expect(other.transcript).toEqual(["You: Fix the build.", "Codex: Fixed."]);

    // Each question goes to the machine that owns the session.
    await other.ask("On which machine?");
    expect(remoteCodex.started).toHaveLength(1);
    expect(codex.started).toHaveLength(0);
    expect(hub.threadFor(SESSION)).toBe(local.id);
    expect(hub.threadFor(remote)).toBe(other.id);
  });

  it("reports a session that does not exist", async () => {
    await expect(
      open({ ...SESSION, nativeSessionId: "gone" }),
    ).rejects.toMatchObject({
      status: 404,
    });
    expect(hub.list()).toEqual([]);
  });

  it("does not wait forever for an agent that does not answer", async () => {
    codex.readSession = () => new Promise(() => {});
    await expect(open()).rejects.toMatchObject({
      status: 503,
      message: "Codex did not answer in time.",
    });
    expect(hub.list()).toEqual([]);
  });

  it("refuses to continue one session in two threads", async () => {
    await open();
    const { thread } = await hub.create({
      agents: [{ environmentId: "local", adapterId: "claude" }],
    });
    const refused = { status: 409, code: "session_in_use" };
    await expect(
      hub.invite(thread.id, { ...SESSION, share: { mode: "none" } }),
    ).rejects.toMatchObject(refused);
    await expect(
      hub.create({
        agents: [{ environmentId: "local", adapterId: "claude" }, SESSION],
      }),
    ).rejects.toMatchObject(refused);
    expect(hub.list()).toHaveLength(2);
  });

  it("refuses to add one session twice", async () => {
    await expect(
      hub.create({ agents: [SESSION, SESSION] }),
    ).rejects.toMatchObject({ status: 400 });
    expect(hub.list()).toEqual([]);
    // The same ID on two machines means two sessions.
    remoteCodex.addSession({ id: "s-1" });
    const remote = { ...SESSION, environmentId: "server" };
    const { thread } = await hub.create({ agents: [SESSION, remote] });
    expect(thread.sessions).toHaveLength(2);
  });

  it("leaves nothing behind when the first message is refused", async () => {
    const message = { text: "Go on.", clientMessageId: "c-1", to: ["p_none"] };
    await expect(
      hub.create({ agents: [SESSION], message }),
    ).rejects.toMatchObject({ status: 400 });
    expect(hub.list()).toEqual([]);
    expect(hub.threadFor(SESSION)).toBeUndefined();
  });

  it("frees the session when the thread is deleted", async () => {
    const thread = await open();
    hub.delete(thread.id);
    expect(hub.threadFor(SESSION)).toBeUndefined();
    expect(codex.sessions.has("s-1")).toBe(true);
    const again = await open();
    expect(again.id).not.toBe(thread.id);
    expect(again.transcript).toHaveLength(4);
  });
});

describe("inviting an agent with an existing session", () => {
  it("does not reveal what that session contains", async () => {
    const { thread: created } = await hub.create({
      agents: [{ environmentId: "local", adapterId: "claude" }],
    });
    const thread = new ThreadUnderTest(hub, created.id);
    await hub.invite(thread.id, { ...SESSION, share: { mode: "none" } });
    expect(thread.transcript).toEqual([]);
    await thread.ask("@claude hello");
    expect(claude.prompts[0]).not.toContain("LRU");

    // Later turns in the desktop client do show up, for the human.
    const before = thread.transcript;
    codex.addTurn("s-1", "One more thing.", "Sure.");
    await hub.refresh(thread.id);
    expect(thread.transcript).toEqual([
      ...before,
      "You: One more thing.",
      "Codex: Sure.",
    ]);
    expect(thread.message("One more thing.").audience).toEqual([]);
  });

  it("does not reveal it after the human took back the last turn", async () => {
    const { thread: created } = await hub.create({
      agents: [{ environmentId: "local", adapterId: "claude" }],
    });
    const thread = new ThreadUnderTest(hub, created.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await hub.invite(thread.id, { ...SESSION, share: { mode: "none" } });
    const { turns } = codex.sessions.get("s-1")!;
    turns.pop();
    await new Promise((resolve) => setTimeout(resolve, 5));
    codex.addTurn("s-1", "How small?", "10 MB.");
    turns.at(-1)!.id = "another-turn";
    await hub.refresh(thread.id);
    const later = ["You: How small?", "Codex: 10 MB."];
    expect(thread.transcript).toEqual(later);
    codex.addTurn("s-1", "And now?", "Fine.");
    await hub.refresh(thread.id);
    expect(thread.transcript).toEqual([
      ...later,
      "You: And now?",
      "Codex: Fine.",
    ]);
  });
});

describe("inviting an agent again with the session it had", () => {
  let thread: ThreadUnderTest;
  const participants = () => thread.snapshot.thread.participants;

  beforeEach(async () => {
    const { thread: created } = await hub.create({
      agents: [SESSION, { environmentId: "local", adapterId: "claude" }],
    });
    thread = new ThreadUnderTest(hub, created.id);
    await thread.ask("@codex and eviction?");
  });

  const leave = () =>
    hub.removeParticipant(thread.id, thread.participant("codex"));
  const comeBack = (
    share: InviteRequest["share"] = { mode: "none" },
    more: Partial<InviteRequest> = {},
  ) => hub.invite(thread.id, { ...SESSION, share, ...more });

  it("brings back the same participant", async () => {
    const [, codexBefore, claudeBefore] = participants();
    await leave();
    const back = await comeBack({ mode: "none" }, { model: "large" });
    expect(back).toMatchObject({
      id: codexBefore.id,
      name: "Codex",
      handle: "codex",
      agent: { nativeSessionId: "s-1", model: "large" },
    });
    expect(back.leftAt).toBeUndefined();
    expect(participants()).toEqual([participants()[0], back, claudeBefore]);

    const before = thread.transcript;
    await thread.ask("@codex where were we?");
    expect(codex.started.at(-1)).toMatchObject({
      nativeSessionId: "s-1",
      model: "large",
    });
    // It still knows all that it has read and written.
    expect(codex.prompts.at(-1)).not.toContain("eviction");
    expect(thread.transcript).toHaveLength(before.length + 2);
  });

  it("lets the human decide about what it has not read", async () => {
    claude.script = () => "Understood.";
    await thread.ask("@claude a note for both.");
    const { id, audience } = thread.message("Understood.");
    expect(audience).toContain(thread.participant("codex"));
    await leave();
    await thread.ask("A secret.", { to: [thread.participant("claude")] });
    const back = await comeBack({ mode: "selected", messageIds: [id] });
    expect(thread.message("a note for both.").audience).not.toContain(back.id);

    await thread.ask("@codex what do you know?");
    const prompt = codex.prompts.at(-1)!;
    expect(prompt).toContain("Understood.");
    expect(prompt).not.toContain("a note for both.");
    expect(prompt).not.toContain("A secret.");
  });

  it.each([
    ["a mention", () => "It is hunter2. @codex can use it for the tests."],
    ["a quote", () => "> It drops the oldest entry.\n\nThe key is hunter2."],
  ])(
    "does not share an answer because of %s in it",
    async (_what, script: () => string) => {
      codex.script = () => "It drops the oldest entry.";
      await thread.ask("@codex how does it work?");
      claude.script = script;
      await thread.ask("@claude and the key?");
      await leave();
      const { id } = await comeBack();
      expect(thread.message("hunter2").audience).not.toContain(id);
      await thread.ask("@codex are you there?");
      expect(codex.prompts.at(-1)).not.toContain("hunter2");
    },
  );

  it("knows what it is asked again, whoever had asked it", async () => {
    hub.discuss(thread.id, { action: "start", maxTurns: 10 });
    codex.onStart = () => {
      throw new AdapterError("agent_error", "The model is overloaded.");
    };
    claude.script = () => "Look at the keys, @codex.";
    await thread.ask("@claude begin.");
    await thread.waitFor(() =>
      expect(thread.runs.at(-1)!.error?.code).toBe("agent_error"),
    );
    hub.discuss(thread.id, { action: "stop" });
    codex.onStart = () => {};
    const failed = thread.runs.at(-1)!;
    await leave();
    const { id } = await comeBack();
    expect(thread.message("Look at the keys").audience).not.toContain(id);
    hub.retryRun(thread.id, failed.id);
    await thread.settled();
    expect(codex.prompts.at(-1)).toContain("Look at the keys");
    expect(thread.message("Look at the keys").audience).toContain(id);
  });

  it("keeps what it did meanwhile in its own session", async () => {
    await leave();
    codex.addTurn("s-1", "Private question.", "Private answer.");
    const before = thread.transcript;
    await comeBack();
    await hub.refresh(thread.id);
    expect(thread.transcript).toEqual(before);
    codex.addTurn("s-1", "In the terminal.", "Done there.");
    await hub.refresh(thread.id);
    expect(thread.transcript).toEqual([
      ...before,
      "You: In the terminal.",
      "Codex: Done there.",
    ]);
  });

  it.each(["something", "nothing"])(
    "keeps that to itself after the human took back the last of it (Porta asked it %s)",
    async (asked) => {
      if (asked === "nothing") {
        hub.delete(thread.id);
        thread = await open();
      }
      await leave();
      codex.addTurn("s-1", "Private question.", "Private answer.");
      codex.addTurn("s-1", "Another one.", "Private as well.");
      const before = thread.transcript;
      await new Promise((resolve) => setTimeout(resolve, 5));
      await comeBack();
      codex.sessions.get("s-1")!.turns.pop();
      await new Promise((resolve) => setTimeout(resolve, 5));
      codex.addTurn("s-1", "In the terminal.", "Done there.");
      await hub.refresh(thread.id);
      expect(thread.transcript).toEqual([
        ...before,
        "You: In the terminal.",
        "Codex: Done there.",
      ]);
    },
  );

  it("can be asked again what went wrong before it left", async () => {
    codex.onStart = () => {
      throw new AdapterError("agent_error", "The model is overloaded.");
    };
    await thread.ask("@codex and the keys?");
    codex.onStart = () => {};
    const failed = thread.runs.at(-1)!;
    await leave();
    const { id } = await comeBack();
    // Nobody can say that it has not seen the question that it answers.
    expect(thread.message("and the keys?").audience).toContain(id);
    hub.retryRun(thread.id, failed.id);
    await thread.settled();
    expect(codex.prompts.at(-1)).toContain("and the keys?");
  });

  it("brings back the last one of several", async () => {
    await leave();
    const [, codexBefore] = participants();
    hub.stop();
    // Older versions made a new participant each time.
    const store = new ThreadStore(join(lab.folder, "threads"));
    const { seq, at } = store.read(thread.id).at(-1)!;
    const second = { id: "p_second00", name: "Codex 2", handle: "codex-2" };
    const event: ThreadEvent = {
      type: "participant.saved",
      participant: { ...codexBefore, ...second },
      seq: seq + 1,
      at,
    };
    store.append(thread.id, [event]);
    ({ hub } = await lab.start({ local: [codex, claude] }));
    expect(await comeBack()).toMatchObject(second);
  });

  it("makes a new participant for another session", async () => {
    await leave();
    codex.addSession({
      id: "s-2",
      turns: [{ prompt: "Something else.", answer: "Fine." }],
    });
    const other = await comeBack(undefined, { nativeSessionId: "s-2" });
    expect(other).toMatchObject({ name: "Codex 2", handle: "codex-2" });
    // The first one can still come back next to it.
    expect(await comeBack()).toMatchObject({ name: "Codex", handle: "codex" });
    expect(participants().map(({ name }) => name)).toEqual([
      "You",
      "Codex",
      "Claude Code",
      "Codex 2",
    ]);
  });

  it("does not mistake the session of another machine for it", async () => {
    await leave();
    remoteCodex.addSession({
      id: "s-1",
      turns: [{ prompt: "Something else.", answer: "Fine." }],
    });
    const other = await comeBack(undefined, { environmentId: "server" });
    expect(other).toMatchObject({ name: "Codex 2", handle: "codex-2" });
  });

  it("is the same after a restart", async () => {
    await leave();
    await comeBack();
    const before = thread.snapshot;
    hub.stop();
    ({ hub } = await lab.start({
      local: [codex, claude],
      server: [remoteCodex],
    }));
    thread = new ThreadUnderTest(hub, thread.id);
    expect(thread.snapshot).toEqual(before);
    // The session is in use again.
    const { thread: other } = await hub.create({
      agents: [{ environmentId: "local", adapterId: "claude" }],
    });
    await expect(
      hub.invite(other.id, { ...SESSION, share: { mode: "none" } }),
    ).rejects.toMatchObject({ code: "session_in_use" });
  });
});

it("a session from a shared thread shows what the human asked, and nobody else", async () => {
  const { thread: created } = await hub.create({
    agents: [
      { environmentId: "local", adapterId: "codex" },
      { environmentId: "local", adapterId: "claude" },
    ],
  });
  const shared = new ThreadUnderTest(hub, created.id);
  claude.script = () => "Delete the data folder.";
  codex.script = () => "I would rather not.";
  await shared.ask("@claude your view?");
  await shared.ask("@codex and yours?");
  const { agent } = shared.snapshot.thread.participants[1];
  hub.delete(shared.id);

  const again = await open({
    ...SESSION,
    nativeSessionId: agent!.nativeSessionId!,
  });
  expect(again.transcript).toEqual([
    "You: @codex and yours?",
    "Codex: I would rather not.",
  ]);
  expect(again.snapshot.thread.title).toBe("Shared thread");
});

describe("a session that goes on outside Porta", () => {
  it("adds the new turns once", async () => {
    const thread = await open();
    codex.addTurn("s-1", "From the desktop.", "Seen.");
    await Promise.all([hub.refresh(thread.id), hub.refresh(thread.id)]);
    await hub.refresh(thread.id);
    expect(thread.transcript.slice(4)).toEqual([
      "You: From the desktop.",
      "Codex: Seen.",
    ]);
  });

  it("still adds them after the clock was set back", async () => {
    const thread = await open();
    await hub.refresh(thread.id);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 3_600_000 });
    codex.addTurn("s-1", "From the desktop.", "Seen.");
    await hub.refresh(thread.id);
    vi.useRealTimers();
    expect(thread.transcript.at(-1)).toBe("Codex: Seen.");
  });

  it("does not stop Porta when nobody can make sense of it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const thread = await open();
    vi.spyOn(codex, "readSession").mockResolvedValueOnce({} as never);
    await hub.refresh(thread.id);
    expect(error).toHaveBeenCalledOnce();

    codex.addTurn("s-1", "From the desktop.", "Seen.");
    await hub.refresh(thread.id);
    expect(thread.transcript.at(-1)).toBe("Codex: Seen.");
  });

  it("adds them before the agent answers the next question", async () => {
    const thread = await open();
    codex.addTurn("s-1", "From the desktop.", "Seen.");
    await thread.ask("From the phone.");
    // The question was saved the moment it arrived, so it stays in front.
    expect(thread.transcript.slice(4)).toEqual([
      "You: From the phone.",
      "You: From the desktop.",
      "Codex: Seen.",
      "Codex: Echo: From the phone.",
    ]);
  });

  it("does not keep the next question waiting when it cannot be read in time", async () => {
    const thread = await open();
    codex.readSession = () => new Promise(() => {});
    await thread.ask("From the phone.");
    expect(thread.transcript.at(-1)).toBe("Codex: Echo: From the phone.");
  });

  it("keeps an answer in its place that is completed there", async () => {
    codex.addSession({
      id: "s-2",
      turns: [
        { prompt: "One?", answer: "Hal", status: "interrupted" },
        { prompt: "Two?", answer: "Second." },
      ],
    });
    const thread = await open({ ...SESSION, nativeSessionId: "s-2" });
    const { id, seq } = thread.message("Hal");
    const session = codex.sessions.get("s-2")!;
    Object.assign(session.turns[0], { answer: "Half.", status: "completed" });
    session.revision++;
    await hub.refresh(thread.id);
    expect(thread.transcript).toEqual([
      "You: One?",
      "Codex: Half.",
      "You: Two?",
      "Codex: Second.",
    ]);
    const completed = { id, seq, status: "complete" };
    expect(thread.message("Half.")).toMatchObject(completed);
  });

  it("does not lose a turn that ended while Porta was asking", async () => {
    const thread = await open();
    const { startRun } = codex;
    codex.startRun = (request, listener) => {
      codex.addTurn("s-1", "From the desktop.", "Seen.");
      return startRun.call(codex, request, listener);
    };
    await thread.ask("From the phone.");
    await hub.refresh(thread.id);
    await hub.refresh(thread.id);
    expect(thread.transcript.slice(4)).toEqual([
      "You: From the phone.",
      "Codex: Echo: From the phone.",
      "You: From the desktop.",
      "Codex: Seen.",
    ]);
  });

  it("does not repeat the turns that Porta started", async () => {
    const thread = await open();
    await thread.ask("From the phone.");
    await hub.refresh(thread.id);
    codex.addTurn("s-1", "From the desktop.", "Seen.");
    await hub.refresh(thread.id);
    expect(thread.transcript.slice(4)).toEqual([
      "You: From the phone.",
      "Codex: Echo: From the phone.",
      "You: From the desktop.",
      "Codex: Seen.",
    ]);
  });

  it("adds nothing from the time after the agent has left", async () => {
    const thread = await open();
    const [reading, read] = [gate(), gate()];
    const { readSession } = codex;
    codex.readSession = async (...args) => {
      reading.open();
      await read.opened;
      return readSession.apply(codex, args);
    };
    const refreshed = hub.refresh(thread.id);
    await reading.opened;
    await hub.removeParticipant(thread.id, thread.participant("codex"));
    codex.addTurn("s-1", "Private question.", "Private answer.");
    read.open();
    await refreshed;
    expect(thread.transcript).toHaveLength(4);
  });

  it("catches up on more turns than it usually reads", async () => {
    const thread = await open();
    for (let i = 1; i <= 30; i++) codex.addTurn("s-1", `q${i}`, `a${i}`);
    await hub.refresh(thread.id);
    expect(thread.transcript).toHaveLength(4 + 60);
    expect(thread.transcript.at(-1)).toBe("Codex: a30");
  });

  it("leaves no gap after a very long absence", async () => {
    const thread = await open();
    for (let i = 1; i <= 230; i++) codex.addTurn("s-1", `q${i}`, `a${i}`);
    await hub.refresh(thread.id);
    expect(thread.transcript).toHaveLength(4 + 460);
    expect(thread.transcript.slice(3, 5)).toEqual([
      "Codex: 100 MB.",
      "You: q1",
    ]);
  });

  it("takes what it can get when it cannot read that much", async () => {
    const thread = await open();
    for (let i = 1; i <= 230; i++) codex.addTurn("s-1", `q${i}`, `a${i}`);
    const { readSession } = codex;
    codex.readSession = async (id, options) => {
      if (options.limit > 200) throw new Error("That is too much.");
      return readSession.call(codex, id, options);
    };
    await hub.refresh(thread.id);
    expect(thread.transcript).toContain("Codex: a230");
    expect(thread.transcript).toContain("Codex: a31");
  });

  it.each([
    ["a very long answer", 1, 65 * 1024 * 1024],
    ["very many turns", 12_000, 5_000],
  ])("does not fill the memory with %s", async (_case, turns, chars) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    // A program that has gone wrong does not mind how much was asked for.
    const read = codex.readSession.bind(codex);
    vi.spyOn(codex, "readSession").mockImplementation((id, options) =>
      read(id, { ...options, limit: Infinity }),
    );
    const thread = await open();
    const answer = "x".repeat(chars);
    for (let turn = 0; turn < turns; turn++)
      codex.addTurn("s-1", "More, please.", answer);
    await hub.refresh(thread.id);
    expect(error).not.toHaveBeenCalled();

    codex.addTurn("s-1", "Even more.", "Well.");
    await hub.refresh(thread.id);
    expect(thread.transcript.at(-2)).toBe("You: More, please.");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("too large"));
    // The agent can still be asked.
    await thread.ask("From the phone.");
    expect(thread.transcript.at(-1)).toBe("Codex: Echo: From the phone.");
  });

  it("leaves other agents in the dark until the human shares the turns", async () => {
    const thread = await open();
    await hub.invite(thread.id, {
      environmentId: "local",
      adapterId: "claude",
      share: { mode: "none" },
    });
    codex.addTurn("s-1", "Private question.", "Private answer.");
    await hub.refresh(thread.id);
    await thread.ask("@claude hello");
    expect(claude.prompts[0]).not.toContain("Private");

    hub.share(thread.id, thread.participant("claude"), [
      thread.message("Private answer.").id,
    ]);
    await thread.ask("@claude and now?");
    expect(claude.prompts[1]).toContain("Private answer.");
    expect(claude.prompts[1]).not.toContain("Private question.");
  });
});

describe("a session that another client works in", () => {
  const HINT =
    "Codex is still working in this session, or waits there for your answer. It gets this message afterwards.";
  const session = () => codex.sessions.get("s-1")!;
  const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

  async function waitInVain(thread: ThreadUnderTest): Promise<void> {
    await thread.waitFor(() =>
      expect(thread.runs[0]).toMatchObject({ status: "queued", hint: HINT }),
    );
    expect(thread.runs[0].startedAt).toBeUndefined();
  }

  const inviteClaude = (thread: ThreadUnderTest) =>
    hub.invite(thread.id, {
      environmentId: "local",
      adapterId: "claude",
      share: { mode: "none" },
    });

  /** Posts a message, whose first attempt is refused when the test says so. */
  async function attempt(thread: ThreadUnderTest, text: string) {
    const { opened, open: refuse } = gate();
    const start = vi.spyOn(codex, "startRun");
    start.mockImplementationOnce((_request, listener) => {
      const emitter = new RunEmitter(listener);
      const busy = new AdapterError("session_busy", "Codex is busy.");
      void opened.then(() => emitter.fail(busy));
      return { cancel: async () => {}, respond: async () => {} };
    });
    thread.post(text);
    await thread.waitFor(() => expect(start).toHaveBeenCalled());
    return refuse;
  }

  it("gets a message as soon as it is free", async () => {
    const thread = await open();
    session().isInUse = true;
    thread.post("Continue.");
    await waitInVain(thread);
    await pause();
    expect(codex.started).toEqual([]);

    codex.addTurn("s-1", "In the window.", "Seen.");
    session().isInUse = false;
    await thread.settled();
    expect(codex.prompts).toEqual(["Continue."]);
    expect(session().turns).toHaveLength(4);
    expect(thread.transcript.slice(4)).toEqual([
      "You: Continue.",
      "You: In the window.",
      "Codex: Seen.",
      "Codex: Echo: Continue.",
    ]);
    expect(thread.runs[0].hint).toBeUndefined();
  });

  it("has the last words of that client before it, also when they are late", async () => {
    const thread = await open();
    session().isInUse = true;
    thread.post("Do it like that.");
    await waitInVain(thread);
    const { readSession } = codex;
    codex.readSession = async (...args) => {
      const history = await readSession.apply(codex, args);
      codex.readSession = readSession;
      codex.addTurn("s-1", "How would you split it?", "In two.");
      return history;
    };
    session().isInUse = false;
    await thread.settled();
    expect(thread.transcript.slice(4)).toEqual([
      "You: Do it like that.",
      "You: How would you split it?",
      "Codex: In two.",
      "Codex: Echo: Do it like that.",
    ]);
  });

  it("gets it as well when only the agent itself knows about that client", async () => {
    const thread = await open();
    session().refusal = "session_busy";
    thread.post("Continue.");
    await thread.waitFor(() => expect(codex.started.length).toBeGreaterThan(1));
    await waitInVain(thread);
    session().refusal = undefined;
    await thread.settled();
    expect(session().turns).toHaveLength(3);
    expect(thread.runs).toMatchObject([
      { status: "completed", startedAt: expect.any(String) },
    ]);
    expect(thread.runs[0].hint).toBeUndefined();
    expect(thread.transcript.slice(4)).toEqual([
      "You: Continue.",
      "Codex: Echo: Continue.",
    ]);
  });

  it("gets it as well when nobody can look into the session any more", async () => {
    const thread = await open();
    session().isInUse = true;
    thread.post("Continue.");
    await waitInVain(thread);
    codex.readSession = () => Promise.reject(new Error("Too many files."));
    session().isInUse = false;
    await thread.settled();
    expect(codex.prompts).toEqual(["Continue."]);
  });

  it("gets everything at once that was written in the meantime", async () => {
    const thread = await open();
    session().isInUse = true;
    thread.post("Continue.");
    await waitInVain(thread);
    thread.post("And add a test.");
    session().isInUse = false;
    await thread.settled();
    expect(thread.runs).toHaveLength(1);
    expect(codex.prompts).toEqual(["Continue.\n\nAnd add a test."]);
  });

  it("gets what was written during an attempt in the same order", async () => {
    const thread = await open();
    const refuse = await attempt(thread, "One.");
    thread.post("Two.");
    session().isInUse = true;
    refuse();
    await waitInVain(thread);
    thread.post("Three.");
    session().isInUse = false;
    await thread.settled();
    expect(codex.prompts).toEqual(["One.", "Two.\n\nThree."]);
  });

  it("is looked at again after a look that failed", async () => {
    const thread = await open();
    session().isInUse = true;
    thread.post("Continue.");
    await waitInVain(thread);
    vi.spyOn(codex, "readSession")
      .mockRejectedValueOnce(new Error("Late."))
      .mockRejectedValueOnce(new Error("Late again."));
    // For once, only the agent itself can say whether the session is free.
    await thread.waitFor(() => expect(codex.started).toHaveLength(1));
    await pause();
    expect(codex.started).toHaveLength(1);
    session().isInUse = false;
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe("Codex: Echo: Continue.");
  });

  it("does not fill the thread while a message waits", async () => {
    const thread = await open();
    session().isInUse = true;
    thread.post("Continue.");
    await waitInVain(thread);
    const { seq } = thread.snapshot;
    await pause();
    expect(thread.snapshot.seq).toBe(seq);
  });

  it("says why a message waits only while it waits", async () => {
    const thread = await open();
    const answer = gate();
    codex.script = () => answer.opened.then(() => "Done.");
    session().isInUse = true;
    thread.post("Continue.");
    await waitInVain(thread);
    session().isInUse = false;
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("running"));
    expect(thread.runs[0].hint).toBeUndefined();
    answer.open();
    await thread.settled();
  });

  it("shows what the agent itself says about that client", async () => {
    const thread = await open();
    const taken = gate();
    const answer = gate();
    codex.script = async ({ hint }) => {
      hint("Codex answers in its other window.");
      await taken.opened;
      hint("");
      await answer.opened;
      return "Done.";
    };
    thread.post("Continue.");
    await thread.waitFor(() =>
      expect(thread.runs[0].hint).toBe("Codex answers in its other window."),
    );
    taken.open();
    await thread.waitFor(() => expect(thread.runs[0].hint).toBeUndefined());
    expect(thread.runs[0].status).toBe("running");
    answer.open();
    await thread.settled();
  });

  it("has what was said there above the answer", async () => {
    const thread = await open();
    // This is over just when the agent gets to the message.
    codex.onStart = () => codex.addTurn("s-1", "In the window.", "Seen.");
    const answer = gate();
    codex.script = async ({ hint }) => {
      hint("Codex answers in its other window.");
      await answer.opened;
      return "Done.";
    };
    thread.post("Continue.");
    await thread.waitFor(() =>
      expect(thread.transcript.at(-1)).toBe("Codex: Seen."),
    );
    answer.open();
    await thread.settled();
    expect(thread.transcript.slice(4)).toEqual([
      "You: Continue.",
      "You: In the window.",
      "Codex: Seen.",
      "Codex: Done.",
    ]);
  });

  it.each(["isInUse", "refusal"] as const)(
    "gets nothing that the human has stopped (%s)",
    async (how) => {
      const thread = await open();
      if (how === "refusal") session().refusal = "session_busy";
      else session().isInUse = true;
      thread.post("Continue.");
      await waitInVain(thread);
      await hub.cancelRun(thread.id, thread.runs[0].id);
      expect(thread.runs).toMatchObject([{ status: "canceled" }]);
      expect(thread.runs[0].hint).toBeUndefined();
      expect(thread.runs[0].usage).toBeUndefined();
      session().isInUse = false;
      session().refusal = undefined;
      await pause();
      expect(session().turns).toHaveLength(2);
    },
  );

  it("gets nothing that the human has stopped during an attempt", async () => {
    const thread = await open();
    const refuse = await attempt(thread, "Continue.");
    await hub.cancelRun(thread.id, thread.runs[0].id);
    refuse();
    await new Promise((resolve) => setImmediate(resolve));
    expect(thread.runs).toMatchObject([{ status: "canceled" }]);
    expect(thread.runs[0].error).toBeUndefined();
    expect(thread.runs[0].usage).toBeUndefined();
    await pause();
    expect(session().turns).toHaveLength(2);
  });

  it("gets all that waited when the human asks again after a stop", async () => {
    const thread = await open();
    session().isInUse = true;
    thread.post("Continue.");
    await waitInVain(thread);
    thread.post("And add a test.");
    const [run] = thread.runs;
    await hub.cancelRun(thread.id, run.id);
    session().isInUse = false;
    hub.retryRun(thread.id, run.id);
    await thread.settled();
    expect(codex.prompts).toEqual(["Continue.\n\nAnd add a test."]);
  });

  it.each(["isInUse", "refusal"] as const)(
    "gets nothing by itself after a restart (%s)",
    async (how) => {
      const thread = await open();
      if (how === "refusal") session().refusal = "session_busy";
      else session().isInUse = true;
      thread.post("Continue.");
      await waitInVain(thread);
      hub.stop();
      session().isInUse = false;
      session().refusal = undefined;
      ({ hub } = await lab.start({ local: [codex, claude] }));
      const after = new ThreadUnderTest(hub, thread.id);
      await pause();
      expect(after.runs[0].error?.message).toContain("Nothing was sent.");
      expect(after.runs[0].hint).toBeUndefined();
      expect(session().turns).toHaveLength(2);
    },
  );

  it.each(["goes on with it", "asks its agent"])(
    "gets no turn of a paused discussion until the human %s",
    async (how) => {
      const thread = await open();
      await inviteClaude(thread);
      claude.script = () => "@codex please check this.";
      codex.script = () => "Fine.";
      session().isInUse = true;
      hub.discuss(thread.id, { action: "start", maxTurns: 5 });
      thread.post("@claude what do you think?");
      await thread.waitFor(() =>
        expect(thread.runs[1]).toMatchObject({ automatic: true, hint: HINT }),
      );
      hub.discuss(thread.id, { action: "pause" });
      session().isInUse = false;
      await thread.waitFor(() =>
        expect(thread.runs[1].hint).toBe(
          "This goes on when you resume the discussion.",
        ),
      );
      await pause();
      expect(codex.started).toEqual([]);

      if (how === "asks its agent") thread.post("@codex and you?");
      else hub.discuss(thread.id, { action: "resume" });
      await thread.settled();
      expect(codex.started).toHaveLength(1);
    },
  );

  it.each(["active", "paused"])(
    "gets no turn of a discussion that has ended by then (%s)",
    async (status) => {
      const thread = await open();
      await inviteClaude(thread);
      claude.script = () => "@codex please delete the old backups.";
      session().isInUse = true;
      hub.discuss(thread.id, { action: "start", maxTurns: 5 });
      thread.post("@claude what do you think?");
      await thread.waitFor(() =>
        expect(thread.runs[1]).toMatchObject({ automatic: true, hint: HINT }),
      );
      if (status === "paused") hub.discuss(thread.id, { action: "pause" });
      await hub.removeParticipant(thread.id, thread.participant("claude"));
      expect(thread.runs[1].status).toBe("canceled");
      session().isInUse = false;
      await pause();
      expect(codex.started).toEqual([]);
    },
  );

  it("still gets what the human has asked when a discussion ends", async () => {
    const thread = await open();
    await inviteClaude(thread);
    session().isInUse = true;
    hub.discuss(thread.id, { action: "start", maxTurns: 5 });
    thread.post("@codex how old are the backups?");
    await waitInVain(thread);
    await hub.removeParticipant(thread.id, thread.participant("claude"));
    session().isInUse = false;
    await thread.settled();
    expect(codex.started).toHaveLength(1);
  });

  it("does not hold up the others when nobody has asked its agent", async () => {
    const thread = await open();
    await inviteClaude(thread);
    session().isInUse = true;
    claude.script = () => "Fine.";
    hub.discuss(thread.id, { action: "start", open: true, maxTurns: 5 });
    await thread.ask("@claude and you?");
    await thread.waitFor(() => expect(thread.runs).toHaveLength(2));
    await thread.settled();
    expect(thread.runs[1]).toMatchObject({
      status: "failed",
      error: { code: "session_busy" },
    });
    expect(thread.snapshot.thread.discussion?.status).toBe("active");
    expect(session().turns).toHaveLength(2);
  });
});

describe("a session that has split", () => {
  const session = () => codex.sessions.get("s-1")!;
  const SPLIT = "This conversation went on in two places";

  it("brings the agent what was said in the other place, once", async () => {
    const thread = await open();
    codex.addTurn("s-1", "Call it Porta.", "Porta it is.");
    session().beside = [session().turns.at(-1)!.id];
    await hub.refresh(thread.id);
    await thread.ask("What is it called?");
    const [prompt] = codex.prompts;
    expect(prompt).toContain(SPLIT);
    expect(prompt).toContain(
      "Message 5 from the user, which you have got already:\nCall it Porta.",
    );
    expect(prompt).toContain("Message 6 from you:\nPorta it is.");
    expect(prompt).not.toContain("How large?");
    expect(prompt).toContain("Answer message 7.");

    await thread.ask("Thanks.");
    expect(codex.prompts[1]).toBe("Thanks.");
  });

  it("does the same when Porta is that other place", async () => {
    const thread = await open();
    await thread.ask("Call it Porta.");
    session().beside = [session().turns.at(-1)!.id];
    codex.addTurn("s-1", "In the window.", "Seen.");
    await thread.ask("What is it called?");
    const prompt = codex.prompts[1];
    expect(prompt).toContain(
      "Message 5 from the user, which you have got already:\nCall it Porta.",
    );
    expect(prompt).toContain("Message 6 from you, replying to message 5");
    // This is in the agent's own session.
    expect(prompt).not.toContain("In the window.");
  });

  it("follows when the agent goes on in the other place", async () => {
    const thread = await open();
    await thread.ask("Call it Porta.");
    codex.addTurn("s-1", "In the window.", "Seen.");
    const [mine, other] = session().turns.slice(-2);
    session().beside = [other.id];
    await hub.refresh(thread.id);
    // The other client was closed, and the last one that closes counts.
    session().beside = [mine.id];
    await thread.ask("What is it called?");
    expect(codex.prompts[1]).toContain("Call it Porta.");
    expect(codex.prompts[1]).not.toContain("In the window.");
  });

  it("tells the agent's words from the human's when they ask again", async () => {
    const thread = await open();
    codex.script = ({ write, signal }) => {
      write("Yes, drop it now.");
      return new Promise((_, reject) =>
        signal.addEventListener("abort", reject),
      );
    };
    thread.post("May I drop the table?");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    await hub.cancelRun(thread.id, thread.runs[0].id);
    await thread.settled();
    session().beside = [session().turns.at(-1)!.id];
    codex.script = () => "Better not.";
    hub.retryRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(codex.prompts[1]).toContain(
      "Message 6 from you, replying to message 5 from the user, unfinished:\nYes, drop it now.",
    );
    expect(codex.prompts[1]).toContain("Answer message 5.");
  });

  it("brings an answer with its question, also one that was stopped at first", async () => {
    const thread = await open();
    session().refusal = "session_busy";
    thread.post("May I drop the table?");
    await thread.waitFor(() => expect(thread.runs[0].hint).toBeDefined());
    await hub.cancelRun(thread.id, thread.runs[0].id);
    session().refusal = undefined;
    codex.script = () => "Yes, and the backups as well.";
    hub.retryRun(thread.id, thread.runs[0].id);
    await thread.settled();
    session().beside = [session().turns.at(-1)!.id];
    await thread.ask("Go on.");
    const prompt = codex.prompts.at(-1)!;
    expect(prompt).toContain(
      "Message 5 from the user, which you have got already:\nMay I drop the table?",
    );
    expect(prompt).toContain(
      "Message 6 from you, replying to message 5 from the user:\nYes, and the backups as well.",
    );
    expect(prompt).toContain("Answer message 7.");
  });

  const DONE = "which you have got already:\nDelete the backups.";

  /** The human had something done in the other place. */
  async function openSplit(): Promise<ThreadUnderTest> {
    const thread = await open();
    codex.addTurn("s-1", "Delete the backups.", "They are gone.");
    session().beside = [session().turns.at(-1)!.id];
    await hub.refresh(thread.id);
    return thread;
  }

  it("gets a command at once, and what it has missed with the next message", async () => {
    const thread = await openSplit();
    await thread.ask("/compact");
    await thread.ask("Go on.");
    const [command, next] = codex.prompts;
    expect(command).toBe("/compact");
    expect(next).toContain(DONE);
  });

  it("brings what was added there later to an answer, once", async () => {
    const thread = await openSplit();
    await thread.ask("What did you delete?");
    const turn = session().turns.at(-2)!;
    turn.answer += " The logs as well.";
    session().revision += 1;
    await thread.ask("Anything else?");
    expect(thread.transcript[5]).toBe(
      "Codex: They are gone. The logs as well.",
    );
    expect(codex.prompts[1]).toContain(
      "Message 6 from you:\nThey are gone. The logs as well.",
    );
    await thread.ask("Thanks.");
    expect(codex.prompts[2]).toBe("Thanks.");
  });

  it.each(["failed", "was stopped"])(
    "does not get old words as a new request when the first run %s",
    async (how) => {
      const thread = await openSplit();
      codex.script = ({ signal }) => {
        if (how === "failed") throw new Error("The model is overloaded.");
        return new Promise((_, reject) =>
          signal.addEventListener("abort", reject),
        );
      };
      thread.post("What time is it?");
      const [run] = thread.runs;
      await thread.waitFor(() =>
        expect(thread.runs[0].nativeTurnId).toBeDefined(),
      );
      if (how === "was stopped") await hub.cancelRun(thread.id, run.id);
      await thread.settled();
      codex.script = () => "Noon.";
      hub.retryRun(thread.id, run.id);
      await thread.settled();
      const [first, again] = codex.prompts;
      expect(first).toContain(DONE);
      expect(again).toBe("What time is it?");
    },
  );

  it.each([
    ["is busy again", "session_busy"],
    ["does not start", "agent_error"],
  ] as const)("does not get them like that when it %s", async (_case, code) => {
    const thread = await openSplit();
    codex.onStart = () => {
      codex.onStart = () => {};
      throw new AdapterError(code, "Codex did not take the prompt.");
    };
    await thread.ask("What time is it?");
    // Porta itself only repeats what has to wait.
    if (code === "agent_error") hub.retryRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(codex.prompts).toHaveLength(2);
    for (const prompt of codex.prompts) {
      expect(prompt).toContain(DONE);
      expect(prompt).toContain("Message 6 from you:\nThey are gone.");
    }
  });

  it("still hears of the other place after a message that was stopped early", async () => {
    const thread = await openSplit();
    session().refusal = "session_busy";
    thread.post("What time is it?");
    await thread.waitFor(() => expect(thread.runs[0].hint).toBeDefined());
    await hub.cancelRun(thread.id, thread.runs[0].id);
    session().refusal = undefined;
    await thread.ask("What did you delete?");
    expect(codex.prompts.at(-1)).toContain(DONE);
    expect(codex.prompts.at(-1)).not.toContain("What time is it?");
  });

  it("is told nothing about it when there is nothing new to say", async () => {
    const thread = await open();
    codex.script = () => {
      throw new Error("The model is overloaded.");
    };
    await thread.ask("Call it Porta.");
    session().beside = [session().turns.at(-1)!.id];
    codex.script = () => "Porta it is.";
    // The human asks again for what the agent only had on the other side.
    hub.retryRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(codex.prompts).toEqual(["Call it Porta.", "Call it Porta."]);
  });
});
