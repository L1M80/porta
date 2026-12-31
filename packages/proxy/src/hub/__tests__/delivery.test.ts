/** What Porta hands to an agent: everything once, and nothing unasked. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CuttableLink,
  gate,
  HubLab,
  type TestDirectory,
  ThreadUnderTest,
} from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

let lab: HubLab;
let hub: ThreadHub;
let directory: TestDirectory;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
let laptop: CuttableLink;

const CODEX = { environmentId: "local", adapterId: "codex" };
const CLAUDE = { environmentId: "laptop", adapterId: "claude" };

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  laptop = new CuttableLink(claude);
  ({ hub, directory } = await lab.start({ local: [codex], laptop: [laptop] }));
});

afterEach(() => lab.dispose());

async function create(
  agents = [CODEX, CLAUDE] as Parameters<ThreadHub["create"]>[0]["agents"],
): Promise<ThreadUnderTest> {
  const { thread } = await hub.create({ agents });
  return new ThreadUnderTest(hub, thread.id);
}

describe("a question that was stopped", () => {
  /** One question is being answered. The next one waits, and is stopped. */
  async function stopSecondQuestion(thread: ThreadUnderTest) {
    const first = gate();
    codex.script = async ({ prompt }) => {
      if (prompt.includes("List the backups.")) await first.opened;
      return "Done.";
    };
    const to = [thread.participant("codex")];
    thread.post("List the backups.", { to });
    await thread.waitFor(() => expect(codex.started).toHaveLength(1));
    const { id } = thread.post("Delete the backups.", { to });
    const run = thread.runs.find(({ triggerId }) => triggerId === id)!;
    await hub.cancelRun(thread.id, run.id);
    return { run, release: first.open };
  }

  it("does not go out with the next one", async () => {
    const thread = await create([CODEX]);
    const { release } = await stopSecondQuestion(thread);
    thread.post("How old are they?");
    release();
    await thread.settled();
    expect(codex.prompts).toEqual(["List the backups.", "How old are they?"]);
  });

  it("goes out when the human asks again", async () => {
    const thread = await create([CODEX]);
    const { run, release } = await stopSecondQuestion(thread);
    release();
    await thread.settled();
    hub.retryRun(thread.id, run.id);
    await thread.settled();
    expect(codex.prompts.slice(1)).toEqual(["Delete the backups."]);
  });

  it("does not take along what others have written", async () => {
    const thread = await create();
    claude.script = () => "The disk is almost full.";
    await thread.ask("@claude how is the disk?");
    const { release } = await stopSecondQuestion(thread);
    release();
    await thread.ask("@claude and now?");
    await thread.ask("@codex what did Claude say?");
    const last = codex.prompts.at(-1)!;
    expect(last.match(/The disk is almost full\./g)).toHaveLength(1);
    expect(last).not.toContain("Delete the backups.");
  });
});

it("a question the agent may have received is not sent again by itself", async () => {
  const thread = await create([CODEX]);
  const { startRun } = codex;
  codex.startRun = (request) => {
    codex.started.push(request);
    return { cancel: async () => {}, respond: async () => {} };
  };
  thread.post("Deploy to production.");
  await thread.waitFor(() => expect(codex.started).toHaveLength(1));
  hub.stop(); // Porta goes down before the agent has confirmed anything.
  codex.startRun = startRun;

  ({ hub } = await lab.start({ local: [codex] }));
  const after = new ThreadUnderTest(hub, thread.id);
  await after.settled();
  expect(after.runs[0].error!.message).toContain("may have received");
  await after.ask("Is the build green?");
  expect(codex.prompts).toEqual([
    "Deploy to production.",
    "Is the build green?",
  ]);

  hub.retryRun(after.id, after.runs[0].id);
  await after.settled();
  expect(codex.prompts[2]).toBe("Deploy to production.");
});

describe("a question that never got to the agent", () => {
  /** A thread over a session that the agent does not go on with for now. */
  async function createRefused(others: (typeof CODEX)[] = []) {
    codex.addSession({ id: "s-1" });
    const thread = await create([
      { ...CODEX, nativeSessionId: "s-1", access: "edit" },
      ...others,
    ] as Parameters<typeof create>[0]);
    const session = codex.sessions.get("s-1")!;
    session.refusal = "agent_unavailable";
    return { thread, session };
  }

  it("does not go out with the next one after a restart", async () => {
    const thread = await create([{ ...CODEX, access: "edit" }] as Parameters<
      typeof create
    >[0]);
    thread.post("Publish the package.");
    hub.stop();
    ({ hub } = await lab.start({ local: [codex], laptop: [laptop] }));
    const after = new ThreadUnderTest(hub, thread.id);
    expect(after.runs[0].error!.message).toContain("Nothing was sent.");

    await after.ask("What time is it?");
    expect(codex.prompts).toEqual(["What time is it?"]);
    hub.retryRun(after.id, after.runs[0].id);
    await after.settled();
    expect(codex.prompts.slice(1)).toEqual(["Publish the package."]);
  });

  it("does not go out with the next one after it failed", async () => {
    const { thread, session } = await createRefused();
    await thread.ask("Publish the package.");
    expect(thread.runs[0].error?.code).toBe("agent_unavailable");
    session.refusal = undefined;
    await thread.ask("What time is it?");
    expect(session.turns.map(({ prompt }) => prompt)).toEqual([
      "What time is it?",
    ]);
  });

  it("does not take along what the human has not shared with the agent since", async () => {
    const { thread, session } = await createRefused([CLAUDE]);
    claude.script = () => "The key is hunter2.";
    await thread.ask("@claude what is the key?");
    await thread.ask("@codex what time is it?");
    await hub.removeParticipant(thread.id, thread.participant("codex"));
    session.refusal = undefined;
    await hub.invite(thread.id, {
      ...CODEX,
      nativeSessionId: "s-1",
      share: { mode: "none" },
    });
    hub.retryRun(thread.id, thread.runs[1].id);
    await thread.settled();
    expect(session.turns[0].prompt).toContain("what time is it?");
    expect(session.turns[0].prompt).not.toContain("hunter2");
  });

  it("does not take along what the human writes while it goes out again", async () => {
    const { thread, session } = await createRefused();
    await thread.ask("Is it ready?");
    session.refusal = undefined;
    hub.retryRun(thread.id, thread.runs[0].id);
    thread.post("Publish the package.");
    await thread.settled();
    expect(session.turns.map(({ prompt }) => prompt)).toEqual([
      "Is it ready?",
      "Publish the package.",
    ]);
  });

  it("goes out again once, however often a client asks for that", async () => {
    const { thread, session } = await createRefused();
    await thread.ask("Publish the package.");
    session.refusal = undefined;
    const [failed] = thread.runs;
    const again = () => hub.retryRun(thread.id, failed.id);
    const { id } = again();
    expect(again().id).toBe(id);
    await thread.settled();
    expect(again()).toMatchObject({ id, status: "completed" });
    await thread.settled();
    expect(session.turns).toHaveLength(1);
  });

  describe("in a thread with several agents", () => {
    const LOST =
      "Message 1 from the user, which Porta could not deliver to you:\n@codex publish the package.";
    const WARNING = "Do not act on what Porta could not deliver";

    it("is known to the agent, but no request any more", async () => {
      const { thread, session } = await createRefused([CLAUDE]);
      await thread.ask("@codex publish the package.");
      session.refusal = undefined;
      await thread.ask("@codex what time is it?");
      const [turn] = session.turns;
      expect(turn.prompt).toContain(LOST);
      expect(turn.prompt).toContain(WARNING);
      expect(turn.prompt).toContain("Answer message 2.");

      await thread.ask("@codex thanks.");
      expect(session.turns[1].prompt).not.toContain("publish the package");
      expect(session.turns[1].prompt).not.toContain(WARNING);
    });

    it("stays that way when the next question has to be repeated", async () => {
      const { thread, session } = await createRefused([CLAUDE]);
      await thread.ask("@codex publish the package.");
      await thread.ask("@codex what time is it?");
      session.refusal = undefined;
      hub.retryRun(thread.id, thread.runs[1].id);
      await thread.settled();
      expect(session.turns[0].prompt).toContain(LOST);
      expect(session.turns[0].prompt).toContain("Answer message 2.");
    });

    it("is a request again when the human asks again", async () => {
      const { thread, session } = await createRefused([CLAUDE]);
      await thread.ask("@codex publish the package.");
      session.refusal = undefined;
      hub.retryRun(thread.id, thread.runs[0].id);
      await thread.settled();
      expect(session.turns[0].prompt).toContain(
        "Message 1 from the user to you:\n@codex publish the package.",
      );
      expect(session.turns[0].prompt).not.toContain(WARNING);
    });
  });
});

describe("an answer that was cut off and completed later", () => {
  /** Claude's machine loses the connection in the middle of an answer. */
  async function cutOff(thread: ThreadUnderTest) {
    const rest = gate();
    claude.script = async ({ write }) => {
      write("Drop the table, ");
      await rest.opened;
      return "Drop the table, but only after the backup.";
    };
    thread.post("@claude may we drop it?");
    await thread.waitFor(() => expect(thread.snapshot.drafts).toHaveLength(1));
    laptop.cut();
    await thread.settled();
    return async () => {
      rest.open();
      laptop.restore();
      directory.announce("laptop");
      await thread.waitFor(() =>
        expect(thread.message("Drop the table").status).toBe("complete"),
      );
    };
  }

  it("reaches an agent that has read the first part", async () => {
    const thread = await create();
    const complete = await cutOff(thread);
    await thread.ask("@codex what did Claude say?");
    expect(codex.prompts[0]).toMatch(
      /Message 2 from agent @claude.*, unfinished:\nDrop the table, \n/,
    );

    await complete();
    await thread.ask("@codex and now?");
    expect(codex.prompts[1]).toMatch(
      /from the user:\nDrop the table, but only after the backup\./,
    );
    await thread.ask("@codex thanks.");
    expect(codex.prompts[2]).not.toContain("Drop the table");
  });

  it("stays hidden from an agent that was invited in between", async () => {
    const thread = await create([CLAUDE]);
    const complete = await cutOff(thread);
    await hub.invite(thread.id, { ...CODEX, share: { mode: "none" } });
    await complete();
    await thread.ask("@codex what do you know?");
    expect(codex.prompts[0]).not.toContain("Drop the table");
  });
});

describe("a quote", () => {
  const SECRET = "The key is hunter2.";

  async function quoteSecret(): Promise<ThreadUnderTest> {
    const thread = await create([CLAUDE]);
    claude.script = () => `${SECRET} Keep it secret.`;
    await thread.ask("What is the key?");
    claude.script = () => "It is easy to remember.";
    await hub.invite(thread.id, { ...CODEX, share: { mode: "none" } });
    return thread;
  }

  it("does not show an agent words from a message it was not given", async () => {
    const thread = await quoteSecret();
    const replyTo = {
      messageId: thread.message(SECRET).id,
      quote: SECRET,
    };
    await thread.ask("@claude why this one?", { replyTo });
    await thread.ask("@codex hello.");
    expect(codex.prompts[0]).toContain("why this one?");
    expect(codex.prompts[0]).not.toContain("hunter2");
  });

  it("shows them when the human puts them in a question to it", async () => {
    const thread = await quoteSecret();
    const replyTo = {
      messageId: thread.message(SECRET).id,
      quote: SECRET,
    };
    await thread.ask("@codex is this a good key?", { replyTo });
    expect(codex.prompts[0]).toContain(`> ${SECRET}\n\n@codex is this`);
    expect(codex.prompts[0]).not.toContain("Keep it secret.");
  });
});

describe("the access level", () => {
  const accessOf = (agent: ScriptedAdapter) =>
    agent.started.map(({ access }) => access);

  it("is one that the agent offers", async () => {
    const thread = await create([{ ...CODEX, access: "edit" }]);
    const problem = "Codex does not have this access level.";
    expect(() =>
      hub.updateParticipant(thread.id, thread.participant("codex"), {
        access: "full",
      }),
    ).toThrow(problem);
    await expect(create([{ ...CODEX, access: "full" }])).rejects.toThrow(
      problem,
    );
  });

  it("counts as it is when a question goes out, not when it was written", async () => {
    const thread = await create([{ ...CODEX, access: "edit" }]);
    const first = gate();
    codex.script = async () => {
      await first.opened;
      throw new Error("Overloaded");
    };
    thread.post("one");
    await thread.waitFor(() => expect(codex.started).toHaveLength(1));
    thread.post("two");
    const setAccess = (access: "ask" | "edit") =>
      hub.updateParticipant(thread.id, thread.participant("codex"), { access });
    setAccess("ask");
    first.open();
    await thread.settled();
    expect(accessOf(codex)).toEqual(["edit", "ask"]);

    setAccess("edit");
    await thread.ask("three");
    setAccess("ask");
    hub.retryRun(thread.id, thread.runs.at(-1)!.id);
    await thread.settled();
    expect(accessOf(codex)).toEqual(["edit", "ask", "edit", "ask"]);
    expect(thread.runs.map(({ access }) => access)).toEqual(accessOf(codex));
  });

  it.each([
    ["edit", "ask"],
    ["auto", "auto"],
  ] as const)(
    "uses the same rule for an agent's question and a retry with %s",
    async (access, expected) => {
      claude.capabilities.accessLevels.push({
        level: "auto",
        name: "Auto",
        description: "",
      });
      const thread = await create([
        { ...CODEX, access: "edit" },
        { ...CLAUDE, access },
      ]);
      codex.script = () => "@claude your turn.";
      claude.script = () => {
        throw new Error("Overloaded");
      };
      hub.discuss(thread.id, { action: "start", maxTurns: 1 });
      await thread.ask("@codex begin.");
      await thread.waitFor(() => expect(claude.started).toHaveLength(1));
      await thread.settled();
      hub.retryRun(thread.id, thread.runs.at(-1)!.id);
      await thread.settled();
      expect(codex.started).toMatchObject([{ access: "edit" }]);
      expect(codex.started[0].unasked).toBeUndefined();
      const notFromHuman = { access: expected, unasked: true };
      expect(claude.started).toMatchObject([notFromHuman, notFromHuman]);
    },
  );
});
