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
      throw new AdapterError("session_busy", "Codex has it open.");
    };
    claude.script = () => "Look at the keys, @codex.";
    await thread.ask("@claude begin.");
    await thread.waitFor(() =>
      expect(thread.runs.at(-1)!.error?.code).toBe("session_busy"),
    );
    hub.discuss(thread.id, { action: "stop" });
    codex.onStart = () => {};
    const failed = thread.runs.at(-1)!;
    await leave();
    const { id } = await comeBack();
    expect(thread.message("Look at the keys").audience).not.toContain(id);
    hub.retryRun(thread.id, failed.id, false);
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
      throw new AdapterError("session_busy", "Codex has it open.");
    };
    await thread.ask("@codex and the keys?");
    codex.onStart = () => {};
    const failed = thread.runs.at(-1)!;
    await leave();
    const { id } = await comeBack();
    // Nobody can say that it has not seen the question that it answers.
    expect(thread.message("and the keys?").audience).toContain(id);
    hub.retryRun(thread.id, failed.id, false);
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

describe("a session that is open in another client", () => {
  it("offers to go on in a copy and leaves the original alone", async () => {
    const thread = await open();
    codex.sessions.get("s-1")!.openElsewhere = true;
    await thread.ask("Continue.");
    const [failed] = thread.runs;
    expect(failed).toMatchObject({
      status: "failed",
      error: { code: "session_busy" },
    });
    expect(codex.sessions.get("s-1")!.turns).toHaveLength(2);

    hub.retryRun(thread.id, failed.id, true);
    await thread.settled();
    expect(thread.transcript.slice(4)).toEqual([
      "You: Continue.",
      "Codex: Echo: Continue.",
    ]);
    const { agent } = thread.snapshot.thread.participants[1];
    expect(agent!.nativeSessionId).not.toBe("s-1");
    expect(hub.threadFor(SESSION)).toBeUndefined();

    // Both sessions change on their own, so their revisions can be the same.
    const copy = codex.sessions.get(agent!.nativeSessionId!)!;
    codex.addTurn(copy.id, "From the desktop.", "Seen.");
    copy.revision = codex.sessions.get("s-1")!.revision;

    // The copied turns are not new, although they are in another session.
    await hub.refresh(thread.id);
    expect(thread.transcript.slice(6)).toEqual([
      "You: From the desktop.",
      "Codex: Seen.",
    ]);
    await thread.ask("Next.");
    expect(thread.transcript).toHaveLength(10);
    expect(codex.started.at(-1)!.nativeSessionId).toBe(copy.id);
  });
});
