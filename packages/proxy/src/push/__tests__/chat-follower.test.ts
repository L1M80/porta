/** One-to-one chats with Antigravity that no page looks at. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AntigravityHarness } from "../../adapters/antigravity/__tests__/harness.js";
import { stepsToItems } from "../../adapters/antigravity/items.js";
import type { AgentBehavior } from "../../testing/behavior.js";
import {
  FakeAgent,
  STATUS,
  STEP,
  type FakeConversation,
  type FakeLanguageServer,
  type FakeWork,
} from "../../testing/fake-language-server.js";
import { gate } from "../../testing/hub-harness.js";
import { ChatFollower } from "../chat-follower.js";
import type { Notice } from "../notifier.js";

const TIMING = {
  activeMs: 5,
  heartbeatMs: 20,
  minActiveMs: 100,
  silenceMs: 60_000,
  restMs: 60_000,
};

const ASKS: AgentBehavior = {
  kind: "ask_command",
  command: "pnpm test",
  allowed: "All green.",
  denied: "Then not.",
};

let antigravity: AntigravityHarness;
let server: FakeLanguageServer;
let chat: FakeConversation;
let follower: ChatFollower;
/** What the browsers were told since the last look. */
let notices: Notice[];
/** Whether the last notification would still be right if it were sent now. */
let isStillNews: (() => boolean | Promise<boolean>) | undefined;
let hasSubscribers: boolean;
let isShared: boolean;

beforeEach(() => prepare());

afterEach(async () => {
  follower.close();
  await antigravity.dispose();
});

async function prepare(waitingStatus?: string): Promise<void> {
  antigravity = await AntigravityHarness.create({ server: { waitingStatus } });
  ({ server } = antigravity);
  chat = server.addConversation({
    title: "Tests",
    workspaceUri: "file:///work/porta",
  });
  notices = [];
  hasSubscribers = true;
  isShared = false;
  watch();
}

function watch(timing: Partial<typeof TIMING> = {}): void {
  follower = new ChatFollower(
    {
      hasSubscribers: () => hasSubscribers,
      notify: async (id, notice, isNews) => {
        notices.push(notice);
        isStillNews = isNews;
        expect(id).toBe(chat.id);
      },
    },
    () => isShared,
    { ...TIMING, ...timing },
  );
}

/** A message goes out through Porta. */
function send(text: string, work: AgentBehavior | FakeWork): void {
  server.next(work);
  server.write(chat.id, text);
  follower.follow(chat.id);
}

/** The human answers the open request in Porta. */
function allow(): void {
  const { id } = openRequest()!;
  server.answer(chat.id, { permission: { allow: true } });
  follower.follow(chat.id, id);
}

/** Something in the background is done, and the agent goes on by itself. */
async function wake(work: FakeWork): Promise<void> {
  chat.status = "CASCADE_RUN_STATUS_RUNNING";
  await work(new FakeAgent(server, chat, "CASCADE_RUN_STATUS_IDLE"));
  chat.status = "CASCADE_RUN_STATUS_IDLE";
}

const openRequest = () =>
  stepsToItems(chat.steps).flatMap((item) =>
    item.kind === "command" && item.status === "waiting"
      ? (item.approval ?? [])
      : [],
  )[0];

/** "Title: text" for each notification since the last look. */
const told = () =>
  notices.splice(0).map(({ title, body }) => `${title}: ${body}`);

/** Waits for exactly one notification. */
async function hear(expected: string): Promise<void> {
  await vi.waitFor(() => expect(notices).not.toEqual([]), 5_000);
  expect(told()).toEqual([expected]);
}

/** How often somebody has looked at the steps. */
const looks = () => server.bodiesOf("GetCascadeTrajectorySteps").length;

/** Antigravity takes its time to say what the chat is, until `goOn` is called. */
function delayDescription() {
  const [asked, answered] = [gate(), gate()];
  server.intercept = async (method) => {
    if (method !== "GetAllCascadeTrajectories") return undefined;
    asked.open();
    await answered.opened;
    return undefined;
  };
  return { isAsked: asked.opened, goOn: answered.open };
}

/** Long enough for several looks at the chat. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 150));

/** Waits until nobody asks Antigravity for anything any more. */
const nobodyLooks = () =>
  vi.waitFor(async () => {
    const before = server.requests.length;
    await quiet();
    expect(server.requests.length).toBe(before);
  }, 5_000);

describe("a chat in which the human waits", () => {
  it("is over with the last answer, which leads back to the chat", async () => {
    send("Fix it.", async (agent) => {
      await agent.say("I will look into it.");
      await agent.say("It is\n\nfixed.");
    });
    await vi.waitFor(() => expect(notices).toHaveLength(1), 5_000);
    expect(notices).toEqual([
      {
        title: "Antigravity · Tests",
        body: "It is fixed.",
        tag: `porta:${chat.id}:finished`,
        path: `porta/${chat.id}`,
      },
    ]);
  });

  it("is not looked at any more once the agent rests", async () => {
    send("Fix it.", { kind: "reply", text: "Fixed." });
    await hear("Antigravity · Tests: Fixed.");
    server.write(chat.id, "And this?"); // In the Antigravity window.
    await nobodyLooks();
    expect(told()).toEqual([]);
  });

  it("can go on with another message", async () => {
    send("Fix it.", { kind: "reply", text: "Fixed." });
    await hear("Antigravity · Tests: Fixed.");
    send("And this?", { kind: "reply", text: "Also fixed." });
    await hear("Antigravity · Tests: Also fixed.");
  });

  it("is no news any more after the next message", async () => {
    send("Fix it.", { kind: "reply", text: "Fixed." });
    await hear("Antigravity · Tests: Fixed.");
    const isNews = isStillNews!;
    expect(isNews()).toBe(true);
    send("And this?", { kind: "hang", partial: "I will" });
    expect(isNews()).toBe(false);
  });

  it("says what went wrong instead of repeating an older answer", async () => {
    send("Fix it.", { kind: "reply", text: "Fixed." });
    await hear("Antigravity · Tests: Fixed.");
    send("And this?", { kind: "fail", message: "The quota is used up." });
    await hear("Antigravity · Tests: The quota is used up.");
  });

  it("does not go back to an older answer when there is no new one", async () => {
    send("Fix it.", { kind: "reply", text: "Fixed." });
    await hear("Antigravity · Tests: Fixed.");
    send("And this?", async (agent) => {
      agent.add({ type: STEP.response, status: STATUS.done });
    });
    await hear("Antigravity · Tests: Antigravity finished without a message.");
  });

  it("is not finished when Antigravity stopped in the middle", async () => {
    send("Fix it.", { kind: "hang", partial: "I will" });
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(0));
    await server.stop();
    await server.start();
    await hear("Antigravity · Tests: Antigravity stopped before it was done.");
  });

  it("is not finished when only its state tells about an error", async () => {
    send("Fix it.", async (agent) => {
      await agent.say("I will look into it.");
      chat.status = "CASCADE_RUN_STATUS_ERROR";
      await agent.pause(60_000);
    });
    await hear(
      "Antigravity · Tests: Antigravity reported an error. Open the conversation there to see it.",
    );
  });

  it("can end with a tool, such as the one that shows a plan", async () => {
    send("Plan it.", async (agent) => {
      await agent.say("Here is my plan.");
      const metadata = agent.call("notify_user");
      agent.add({
        type: "CORTEX_STEP_TYPE_NOTIFY_USER",
        status: STATUS.done,
        metadata,
      });
    });
    await hear("Antigravity · Tests: Here is my plan.");
  });

  it("is finished even if a step before the answer cannot be read", async () => {
    send("Fix it.", async (agent) => {
      chat.brokenStep = chat.steps.length;
      agent.add({ type: STEP.command, status: STATUS.done });
      await agent.say("Fixed.");
    });
    await hear("Antigravity · Tests: Fixed.");
  });

  it("is left alone while no browser wants notifications", async () => {
    hasSubscribers = false;
    send("Fix it.", { kind: "reply", text: "Fixed." });
    await quiet();
    expect(server.requests).toEqual([]);
  });

  it("is left alone when the last browser does not want them any more", async () => {
    send("Fix it.", { kind: "hang", partial: "I will" });
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(0));
    hasSubscribers = false;
    await nobodyLooks();
  });

  it("is given up when Antigravity is gone", async () => {
    watch({ silenceMs: 300 });
    send("Fix it.", { kind: "hang", partial: "I will" });
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(0));
    await server.stop();
    const log = vi.mocked(console.log);
    const end = /^\[push:.{8}\] not followed after .* quiet minutes$/;
    await vi.waitFor(
      () => expect(log).toHaveBeenLastCalledWith(expect.stringMatching(end)),
      5_000,
    );
    log.mockClear();
    // It would go on with the same chat otherwise.
    await server.start();
    await quiet();
    expect(log).not.toHaveBeenCalled();
    expect(told()).toEqual([]);
  });

  it("is not given up while the agent works without a word", async () => {
    watch({ silenceMs: 300 });
    send("Fix it.", async (agent) => {
      await agent.pause(700);
      await agent.say("Fixed.");
    });
    await hear("Antigravity · Tests: Fixed.");
  });
});

describe("an agent that something in the background can wake", () => {
  const useSubagent: FakeWork = async (agent) => {
    const metadata = agent.call("invoke_subagent", {
      Subagents: [{ Role: "Tester" }],
    });
    agent.add({
      type: "CORTEX_STEP_TYPE_INVOKE_SUBAGENT",
      status: STATUS.done,
      metadata,
    });
  };
  const startCommand: FakeWork = async (agent) => {
    const metadata = agent.call("run_command", { CommandLine: "pnpm test" });
    agent.add({
      type: STEP.command,
      status: STATUS.running,
      metadata,
      runCommand: { commandLine: "pnpm test" },
    });
  };

  it.each([
    ["a sub-agent", useSubagent],
    ["a command", startCommand],
  ])("is followed on while %s is at work", async (_what, start) => {
    send("Test it.", async (agent) => {
      await start(agent);
      await agent.say("The tests are running.");
    });
    await hear("Antigravity · Tests: The tests are running.");
    await quiet();
    await wake((agent) => agent.say("Three tests fail."));
    await hear("Antigravity · Tests: Three tests fail.");
  });

  it("is followed on when the sub-agent began long ago", async () => {
    send("Test it.", async (agent) => {
      await useSubagent(agent);
      await agent.wasRead();
      for (let count = 0; count < 25; count++)
        agent.add({ type: STEP.command, status: STATUS.done });
      await agent.say("I wait for the tester.");
    });
    await hear("Antigravity · Tests: I wait for the tester.");
    await wake((agent) => agent.say("Three tests fail."));
    await hear("Antigravity · Tests: Three tests fail.");
  });

  it("does not repeat itself when it has nothing to add", async () => {
    send("Test it.", async (agent) => {
      await useSubagent(agent);
      await agent.say("The tests are running.");
    });
    await hear("Antigravity · Tests: The tests are running.");
    await wake((agent) => agent.pause(150));
    await quiet();
    expect(told()).toEqual([]);
  });

  it("is left to the hub when a thread makes it go on", async () => {
    send("Test it.", async (agent) => {
      await useSubagent(agent);
      await agent.say("The tests are running.");
    });
    await hear("Antigravity · Tests: The tests are running.");
    isShared = true;
    send("How long?", (agent) => agent.say("Five minutes."));
    await hear("Antigravity · Tests: Five minutes.");
    await wake((agent) => agent.say("Hello Codex."));
    await nobodyLooks();
    expect(told()).toEqual([]);
  });

  it("is given up when it rests for long", async () => {
    watch({ restMs: 100 });
    send("Test it.", async (agent) => {
      await useSubagent(agent);
      await agent.say("The tests are running.");
    });
    await hear("Antigravity · Tests: The tests are running.");
    await nobodyLooks();
  });
});

describe("a chat in which the agent works already", () => {
  let end: ReturnType<typeof gate>;

  beforeEach(async () => {
    end = gate();
    server.next(async (agent) => {
      await end.opened;
      await agent.say("Fixed.");
    });
    // This has not gone through Porta, or it did before Porta started again.
    server.write(chat.id, "Fix it.");
    await vi.waitFor(() =>
      expect(chat.status).toBe("CASCADE_RUN_STATUS_RUNNING"),
    );
  });

  it("is followed on", async () => {
    // This one rests.
    server.addConversation({ title: "Older" });
    await follower.resume();
    end.open();
    await hear("Antigravity · Tests: Fixed.");
  });

  it("is left to the hub when it belongs to a thread", async () => {
    isShared = true;
    await follower.resume();
    await nobodyLooks();
    expect(looks()).toBe(0);
  });

  it("is left alone while no browser wants notifications", async () => {
    hasSubscribers = false;
    await follower.resume();
    expect(server.requests).toEqual([]);
  });
});

describe.each(["idle", "running"])(
  "an agent that asks, and is %s meanwhile",
  (status) => {
    beforeEach(async () => {
      follower.close();
      await antigravity.dispose();
      await prepare(`CASCADE_RUN_STATUS_${status.toUpperCase()}`);
    });

    it("needs an answer once, and goes on after it", async () => {
      send("Test it.", ASKS);
      await hear("Antigravity needs your answer: pnpm test");
      await quiet();
      expect(told()).toEqual([]);

      allow();
      await hear("Antigravity · Tests: All green.");
    });

    it("can ask for one thing after the other", async () => {
      send("Test it.", async (agent) => {
        for (const command of ["pnpm test", "pnpm build"]) {
          const { update } = await agent.ask({
            type: STEP.command,
            runCommand: { proposedCommandLine: command },
          });
          update({ status: STATUS.done });
        }
        await agent.say("Both done.");
      });
      await hear("Antigravity needs your answer: pnpm test");
      allow();
      await hear("Antigravity needs your answer: pnpm build");
      allow();
      await hear("Antigravity · Tests: Both done.");
    });

    it("goes on after an answer in Antigravity as well", async () => {
      send("Test it.", ASKS);
      await hear("Antigravity needs your answer: pnpm test");
      const isNews = isStillNews!;
      await quiet();
      expect(isNews()).toBe(true);
      server.answer(chat.id, { permission: { allow: true } });
      await hear("Antigravity · Tests: All green.");
      expect(isNews()).toBe(false);
    });

    it("needs none any more after the human has stopped it there", async () => {
      send("Test it.", ASKS);
      await hear("Antigravity needs your answer: pnpm test");
      await quiet();
      server.cancel(chat.id);
      await vi.waitFor(() => expect(isStillNews!()).toBe(false));
      await quiet();
      expect(told()).toEqual([]);
    });

    it("can wait for something that Porta does not know", async () => {
      send("Look it up.", async (agent) => {
        const { update } = await agent.ask({
          type: "CORTEX_STEP_TYPE_BROWSER_SUBAGENT",
          metadata: { toolSummary: "Open a page in the browser" },
        });
        update({ status: STATUS.done });
        await agent.say("The page is open.");
      });
      await hear(
        "Antigravity needs your answer: Open a page in the browser: Answer this in the agent's own app.",
      );
      server.answer(chat.id, {});
      await hear("Antigravity · Tests: The page is open.");
    });

    it("says no more after the human has stopped it", async () => {
      send("Test it.", ASKS);
      await hear("Antigravity needs your answer: pnpm test");
      server.cancel(chat.id);
      follower.forget(chat.id);
      expect(isStillNews!()).toBe(false);
      await quiet();
      expect(told()).toEqual([]);
    });
  },
);

describe("the human", () => {
  it("can take longer than anybody looks at the chat", async () => {
    watch({ restMs: 100 });
    send("Test it.", ASKS);
    await hear("Antigravity needs your answer: pnpm test");
    await nobodyLooks();
    allow();
    await hear("Antigravity · Tests: All green.");
  });

  it("does not hear about a request that they have answered already", async () => {
    // Nobody was watching when it came.
    server.next(ASKS);
    server.write(chat.id, "Test it.");
    await vi.waitFor(() => expect(openRequest()).toBeDefined());

    watch({ minActiveMs: 1_000 });
    follower.follow(chat.id, openRequest()!.id);
    // It takes Antigravity a moment to go on.
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(0));
    server.answer(chat.id, { permission: { allow: true } });
    await hear("Antigravity · Tests: All green.");
  });

  it("does not hear twice about a request that a thread has made", async () => {
    server.next(ASKS);
    server.write(chat.id, "Test it.");
    await vi.waitFor(() => expect(openRequest()).toBeDefined());
    isShared = true;
    allow();
    await nobodyLooks();
    expect(told()).toEqual([]);
  });

  it("hears about their message to a chat that a thread has as well", async () => {
    isShared = true;
    send("Test it.", ASKS);
    await hear("Antigravity needs your answer: pnpm test");
    allow();
    await hear("Antigravity · Tests: All green.");
  });

  it("does not hear about a turn that they stopped in Antigravity", async () => {
    send("Fix it.", { kind: "hang", partial: "I will" });
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(0));
    server.cancel(chat.id);
    await vi.waitFor(
      () =>
        expect(console.log).toHaveBeenCalledWith(
          expect.stringMatching(/→ IDLE$/),
        ),
      5_000,
    );
    await quiet();
    expect(told()).toEqual([]);
  });

  it("does not hear about an answer that they have already replied to", async () => {
    const end = gate();
    send("Fix it.", async (agent) => {
      await end.opened;
      await agent.say("Fixed.");
    });
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(0));
    const { isAsked, goOn } = delayDescription();
    end.open();
    await isAsked;
    send("And this?", { kind: "reply", text: "Also fixed." });
    goOn();
    await hear("Antigravity · Tests: Also fixed.");
  });

  it("does not hear about a request of an agent that they have just stopped", async () => {
    const work = gate();
    send("Test it.", async (agent) => {
      await work.opened;
      const runCommand = { proposedCommandLine: "pnpm test" };
      await agent.ask({ type: STEP.command, runCommand });
    });
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(0));
    const { isAsked, goOn } = delayDescription();
    work.open();
    await isAsked;
    server.cancel(chat.id);
    follower.forget(chat.id);
    goOn();
    await quiet();
    expect(told()).toEqual([]);
  });

  it("hears about it even if Antigravity cannot say what the chat is", async () => {
    server.intercept = (method) => {
      if (method === "GetAllCascadeTrajectories") throw new Error("Not now.");
      return undefined;
    };
    send("Fix it.", { kind: "reply", text: "Fixed." });
    await vi.waitFor(() => expect(notices).toHaveLength(1), 10_000);
    expect(notices[0]).toMatchObject({
      title: "Antigravity",
      body: "Fixed.",
      path: `unknown/${chat.id}`,
    });
  }, 15_000);
});
