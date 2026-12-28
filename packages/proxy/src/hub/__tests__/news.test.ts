/** What the hub reports, for everybody who is not looking at the thread. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdapterError } from "../../adapters/types.js";
import type { ApprovalRequest } from "../../contract/index.js";
import {
  CuttableLink,
  gate,
  HubLab,
  ThreadUnderTest,
  type TestDirectory,
} from "../../testing/hub-harness.js";
import {
  ScriptedAdapter,
  type AgentScript,
} from "../../testing/scripted-adapter.js";
import { outcomeOf } from "../run-outcome.js";
import type { ThreadHub } from "../thread-hub.js";

const CODEX = { environmentId: "local", adapterId: "codex" };
const CLAUDE = { environmentId: "laptop", adapterId: "claude" };

let lab: HubLab;
let hub: ThreadHub;
let directory: TestDirectory;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
/** Claude works on another machine. */
let laptop: CuttableLink;
let thread: ThreadUnderTest;

beforeEach(async () => {
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude" });
  laptop = new CuttableLink(claude);
  await start();
  thread = await open();
});

afterEach(() => {
  vi.restoreAllMocks();
  lab.dispose();
});

async function start(): Promise<void> {
  ({ hub, directory } = await lab.start({ local: [codex], laptop: [laptop] }));
}

/** The agents live on. */
async function restart(): Promise<void> {
  await start();
  thread = new ThreadUnderTest(hub, thread.id);
}

async function open(nativeSessionId?: string): Promise<ThreadUnderTest> {
  const { thread } = await hub.create({
    agents: [{ ...CODEX, nativeSessionId }, CLAUDE],
  });
  return new ThreadUnderTest(hub, thread.id);
}

/** What has been reported since the last look. */
const news = (): string[] =>
  lab.news.splice(0).map((item) => {
    const nameOf = (id: string) =>
      item.thread.participants.find((person) => person.id === id)!.name;
    if (item.type === "asked") {
      const { participantId, request } = item.approval;
      return `${nameOf(participantId)} asks: ${request.title}`;
    }
    const name = nameOf(item.run.participantId);
    return `${name}: ${outcomeOf(item.run, name) ?? item.reply?.text}`;
  });

const request = (id: string, title: string): ApprovalRequest => ({
  id,
  kind: "command",
  title,
  options: [{ id: "yes", intent: "allow", label: "Allow" }],
});

/** Works until it is stopped. */
const works: AgentScript = ({ signal }) =>
  new Promise((_, reject) => signal.addEventListener("abort", () => reject()));

/** What an agent says in its turns. It passes when there is nothing left. */
function says(agent: ScriptedAdapter, ...answers: string[]): void {
  agent.script = () => answers.shift() ?? "[pass]";
}

const fails =
  (message: string): AgentScript =>
  () => {
    throw new Error(message);
  };

/** Until the agent of this run is at work. */
const working = (run = 0) =>
  thread.waitFor(() => expect(thread.runs[run]?.nativeTurnId).toBeDefined());

/** Long enough for an automatic turn to begin. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 40));

describe("a request", () => {
  it("is reported once, however often the agent repeats it", async () => {
    codex.script = async ({ ask }) => {
      void ask(request("r1", "Run the tests?"));
      void ask(request("r1", "Run the tests?"));
      await ask(request("r2", "Delete the folder?"));
      return "Deleted.";
    };
    thread.post("@codex go.");
    await thread.waitFor(() =>
      expect(thread.snapshot.approvals).toHaveLength(2),
    );
    expect(news()).toEqual([
      "Codex asks: Run the tests?",
      "Codex asks: Delete the folder?",
    ]);

    const { id } = thread.snapshot.approvals[1];
    await hub.respond(thread.id, id, { optionId: "yes" });
    await thread.settled();
    expect(news()).toEqual(["Codex: Deleted."]);
  });

  it("is reported again when the answer got lost", async () => {
    codex.script = async ({ ask }) => {
      await ask(request("r1", "Run the tests?"));
      return "";
    };
    const { startRun } = codex;
    codex.startRun = (...args) => ({
      ...startRun.apply(codex, args),
      respond: async () => {
        throw new AdapterError("connection_lost", "The connection was lost.");
      },
    });
    thread.post("@codex go.");
    await thread.waitFor(() => expect(news()).toHaveLength(1));
    const [{ id }] = thread.snapshot.approvals;
    await expect(
      hub.respond(thread.id, id, { optionId: "yes" }),
    ).rejects.toMatchObject({ code: "connection_lost" });
    expect(news()).toEqual(["Codex asks: Run the tests?"]);
  });

  it("is reported again when the machine is back", async () => {
    claude.script = async ({ ask }) => {
      await ask(request("r1", "Run the tests?"));
      return "";
    };
    thread.post("@claude go.");
    await thread.waitFor(() => expect(news()).toHaveLength(1));
    laptop.cut();
    await thread.settled();
    expect(news()).toEqual(["Claude: The connection was lost."]);

    laptop.restore();
    directory.announce("laptop");
    await thread.waitFor(() =>
      expect(news()).toEqual(["Claude asks: Run the tests?"]),
    );
  });

  it("is not reported again after a restart, unless it is a new one", async () => {
    const meanwhile = gate();
    codex.script = async ({ ask }) => {
      void ask(request("r1", "Run the tests?"));
      await meanwhile.opened;
      await ask(request("r2", "Delete the folder?"));
      return "";
    };
    thread.post("@codex go.");
    await thread.waitFor(() => expect(news()).toHaveLength(1));
    hub.stop();
    meanwhile.open();
    await restart();
    await thread.waitFor(() =>
      expect(thread.snapshot.approvals.map(({ status }) => status)).toEqual([
        "pending",
        "pending",
      ]),
    );
    expect(news()).toEqual(["Codex asks: Delete the folder?"]);
  });
});

describe("the end of the work", () => {
  it("is reported with the last answer, once all have finished", async () => {
    const slow = gate();
    codex.script = () => "Use a map.";
    claude.script = () => slow.opened.then(() => "Use a cache.");
    thread.post("@codex @claude how do we do it?");
    await thread.waitFor(() =>
      expect(thread.transcript.at(-1)).toBe("Codex: Use a map."),
    );
    expect(news()).toEqual([]);
    slow.open();
    await thread.settled();
    expect(news()).toEqual(["Claude: Use a cache."]);
  });

  it("says what went wrong instead of repeating an older answer", async () => {
    says(codex, "Use a map.");
    await thread.ask("@codex how do we do it?");
    codex.script = fails("The usage limit is hit.");
    await thread.ask("@codex and how large?");
    expect(news()).toEqual([
      "Codex: Use a map.",
      "Codex: The usage limit is hit.",
    ]);
  });

  it("is reported again when an agent has finished after all", async () => {
    const slow = gate();
    claude.script = () => slow.opened.then(() => "All green.");
    thread.post("@claude run the tests.");
    await working();
    laptop.cut();
    await thread.settled();
    expect(news()).toEqual(["Claude: The connection was lost."]);

    slow.open();
    laptop.restore();
    directory.announce("laptop");
    await thread.waitFor(() => expect(news()).toEqual(["Claude: All green."]));
  });

  it("is reported with an answer that Porta was to ask for once more", async () => {
    const slow = gate();
    claude.script = () => slow.opened.then(() => "Published.");
    thread.post("@claude publish it.");
    await working();
    laptop.cut();
    await thread.settled();
    expect(news()).toEqual(["Claude: The connection was lost."]);

    laptop.restore();
    hub.retryRun(thread.id, thread.runs[0].id);
    await thread.waitFor(() => expect(thread.runs[0].status).toBe("running"));
    slow.open();
    await thread.settled();
    expect(claude.started).toHaveLength(1);
    expect(news()).toEqual(["Claude: Published."]);
  });

  it("is reported once when a machine stays away", async () => {
    claude.script = works;
    thread.post("@claude go.");
    await working();
    laptop.cut();
    await thread.settled();
    expect(news()).toHaveLength(1);
    for (let times = 0; times < 3; times++) {
      directory.announce("laptop");
      await thread.settled();
    }
    expect(news()).toEqual([]);
  });

  it("is not reported when the human has stopped the agent", async () => {
    codex.script = works;
    thread.post("@codex go.");
    await working();
    await hub.cancelRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(thread.runs[0].status).toBe("canceled");
    expect(news()).toEqual([]);
  });

  it("is reported when Porta was away in the meantime", async () => {
    const slow = gate();
    codex.script = () => slow.opened.then(() => "Done.");
    thread.post("@codex go.");
    await working();
    hub.stop();
    slow.open();
    await restart();
    await thread.settled();
    expect(news()).toEqual(["Codex: Done."]);

    await restart();
    expect(news()).toEqual([]);
  });

  it("is reported when a restart kept a question from going out", async () => {
    codex.addSession({ id: "s1", turns: [{ prompt: "Hi", answer: "Hello" }] });
    thread = await open("s1");
    codex.readSession = () => new Promise(() => {});
    thread.post("@codex go.");
    hub.stop();
    await restart();
    expect(news()).toEqual([
      "Codex: Porta stopped before it asked Codex. Nothing was sent.",
    ]);
  });

  it("is not reported for turns from the agent's own program", async () => {
    codex.addSession({ id: "s1", turns: [{ prompt: "Hi", answer: "Hello" }] });
    thread = await open("s1");
    codex.addTurn("s1", "From the desktop.", "Seen.");
    await hub.refresh(thread.id);
    expect(thread.transcript.at(-1)).toBe("Codex: Seen.");
    expect(news()).toEqual([]);
  });

  it("is not reported when an answer turns up in the agent's session", async () => {
    const slow = gate();
    claude.script = () => slow.opened.then(() => "Done anyway.");
    thread.post("@claude go.");
    await working();
    laptop.cut();
    await thread.settled();
    expect(news()).toEqual(["Claude: The connection was lost."]);

    slow.open();
    await thread.waitFor(() =>
      expect([...claude.sessions.values()][0].turns[0].status).toBe(
        "completed",
      ),
    );
    laptop.restore();
    await hub.refresh(thread.id);
    expect(thread.transcript.at(-1)).toBe("Claude: Done anyway.");
    expect(news()).toEqual([]);
  });

  it("is reported only once when an agent does not react to a Stop", async () => {
    const slow = gate();
    codex.script = () => slow.opened.then(() => "Done anyway.");
    const { startRun } = codex;
    codex.startRun = (...args) => ({
      ...startRun.apply(codex, args),
      cancel: async () => {},
    });
    thread.post("@codex go.");
    await working();
    await hub.cancelRun(thread.id, thread.runs[0].id);
    await thread.settled();
    expect(news()).toEqual([
      expect.stringContaining("Codex did not confirm that it stopped."),
    ]);

    slow.open();
    await thread.waitFor(() =>
      expect(thread.transcript.at(-1)).toBe("Codex: Done anyway."),
    );
    expect(news()).toEqual([]);
  });

  it("does not depend on whether somebody can be told", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(lab.news, "push").mockImplementation(() => {
      throw new Error("Nobody is there.");
    });
    says(codex, "One.", "Two.");
    await thread.ask("@codex first?");
    await thread.ask("@codex second?");
    expect(thread.transcript.at(-1)).toBe("Codex: Two.");
    expect(error.mock.calls).toEqual([
      ["[threads] could not pass on what has happened: Nobody is there."],
      ["[threads] could not pass on what has happened: Nobody is there."],
    ]);
  });
});

describe("agents that answer each other", () => {
  const discuss = (open: boolean) =>
    hub.discuss(thread.id, { action: "start", open, maxTurns: 10 });

  it("are not reported between two turns", async () => {
    discuss(false);
    says(codex, "@claude your view?");
    says(claude, "It is fine.");
    await thread.ask("@codex how do we do it?");
    expect(thread.transcript).toHaveLength(3);
    expect(news()).toEqual(["Claude: It is fine."]);
  });

  describe("while they may join in by themselves", () => {
    beforeEach(() => {
      says(codex);
      says(claude);
      discuss(true);
    });

    const ask = async (text: string, to?: string[]) => {
      await thread.ask(text, { to });
      await quiet();
      await thread.settled();
    };

    it("are reported once nobody has anything to add", async () => {
      const thinking = gate();
      says(codex, "Use a map.");
      claude.script = () => thinking.opened.then(() => "[pass]");
      thread.post("@codex how do we do it?");
      await thread.waitFor(() => expect(claude.started).toHaveLength(1));
      expect(thread.transcript.at(-1)).toBe("Codex: Use a map.");
      expect(news()).toEqual([]);
      thinking.open();
      await thread.settled();
      expect(news()).toEqual(["Codex: Use a map."]);
    });

    it("are reported with the answer, not with an agent that could not join in", async () => {
      says(codex, "Use a map.");
      claude.script = fails("The usage limit is hit.");
      await ask("@codex how do we do it?");
      expect(news()).toEqual(["Codex: Use a map."]);
    });

    it("are reported when none of them can answer a question for everybody", async () => {
      says(codex, "Use a map.");
      await ask("@codex how do we do it?");
      expect(news()).toEqual(["Codex: Use a map."]);

      codex.script = claude.script = fails("The usage limit is hit.");
      await ask("Any other ideas?", []);
      expect(news()).toEqual([
        expect.stringMatching(/^(Codex|Claude): The usage limit is hit\.$/),
      ]);

      // That did not get any better, but nobody goes back to the old answer.
      says(codex);
      says(claude);
      await ask("Just a note.", []);
      expect(news()).toEqual([]);
    });

    it("are not reported when a note leads to nothing", async () => {
      says(codex, "Use a map.");
      await ask("@codex how do we do it?");
      expect(news()).toHaveLength(1);
      await ask("Just a note.", []);
      expect(codex.started).toHaveLength(2);
      expect(news()).toEqual([]);
    });

    it("are not reported when the human stops the one that joined in", async () => {
      says(codex, "Use a map.");
      claude.script = works;
      thread.post("@codex how do we do it?");
      await working(1);
      await hub.cancelRun(thread.id, thread.runs[1].id);
      await thread.settled();
      expect(thread.runs[1].status).toBe("canceled");
      expect(news()).toEqual([]);
    });
  });
});
