/** What only the Antigravity adapter does. The contract suite covers the rest. */

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discovery } from "../../../routing.js";
import { RunRecorder } from "../../../testing/adapter-contract.js";
import type { AgentBehavior } from "../../../testing/behavior.js";
import {
  Disconnect,
  Refusal,
  STATUS,
  STEP,
  type FakeAgent,
  type FakeConversation,
  type FakeWork,
} from "../../../testing/fake-language-server.js";
import type { ApprovalResponse } from "../../../contract/index.js";
import { keyOfUpdate } from "../../live-input.js";
import type { RecoverRequest, RunRequest } from "../../types.js";
import type { NativeStep } from "../steps.js";
import { AntigravityHarness } from "./harness.js";

let porta: AntigravityHarness;

beforeEach(async () => {
  porta = await AntigravityHarness.create();
});

afterEach(async () => {
  vi.useRealTimers();
  await porta.dispose();
});

const reply = (text: string): AgentBehavior => ({ kind: "reply", text });
const hang = (partial: string): AgentBehavior => ({ kind: "hang", partial });
const askCommand: AgentBehavior = {
  kind: "ask_command",
  command: "make",
  allowed: "Built it.",
  denied: "Did not build it.",
};

function start(overrides: Partial<RunRequest> = {}) {
  const recorder = new RunRecorder();
  const request: RunRequest = {
    runId: `run_${randomUUID()}`,
    cwd: porta.cwd,
    prompt: "Review the design",
    promptId: randomUUID(),
    access: "ask",
    ...overrides,
  };
  const run = porta.adapter.startRun(request, recorder.listener);
  return { run, recorder, request };
}

/** Runs one message to its end. */
async function play(
  work: AgentBehavior | FakeWork,
  overrides: Partial<RunRequest> = {},
) {
  porta.next(work);
  const { recorder } = start(overrides);
  const result = await recorder.result();
  return { recorder, result, ...idsOf(recorder) };
}

function recover(request: Omit<RecoverRequest, "runId" | "promptId">) {
  const recorder = new RunRecorder();
  const run = porta.adapter.recoverRun(
    { runId: "run_1", promptId: randomUUID(), ...request },
    recorder.listener,
  );
  return { run, recorder };
}

const idsOf = (recorder: RunRecorder) => ({
  nativeSessionId: recorder.of("session")[0]?.nativeSessionId,
  nativeTurnId: recorder.of("accepted")[0]?.nativeTurnId,
});
const writing = (recorder: RunRecorder, text: string) =>
  recorder.until(() => (recorder.draft() === text ? true : undefined));
const conversationOf = (recorder: RunRecorder) =>
  porta.server.conversations.get(idsOf(recorder).nativeSessionId)!;
const bodyOf = (method: string) => porta.server.bodiesOf(method).at(-1)!;

const NOT_CONFIRMED = {
  code: "stop_unconfirmed",
  message: expect.stringContaining("Antigravity did not confirm"),
};

const user = (text: string, createdAt?: string): NativeStep => ({
  type: STEP.user,
  status: STATUS.done,
  metadata: { createdAt },
  userInput: { items: [{ text }] },
});
const answer = (text: string): NativeStep => ({
  type: STEP.response,
  status: STATUS.done,
  plannerResponse: { modifiedResponse: text },
});

/** Runs a command that prints something else than text. */
const printBytes = async (agent: FakeAgent, isAsked = false) => {
  const step = {
    type: STEP.command,
    metadata: agent.call("run_command"),
    runCommand: { commandLine: "type notes.txt" },
  };
  const update = isAsked
    ? (await agent.ask(step)).update
    : agent.add({ ...step, status: STATUS.running });
  await agent.pause(30);
  agent.conversation.brokenStep = agent.conversation.steps.length - 1;
  update({ status: STATUS.done });
  await agent.pause(30);
};

describe("live input", () => {
  const input = (nativeTurnId: string, prompt: string) => ({
    nativeTurnId,
    prompt,
    promptId: randomUUID(),
  });

  it("takes two corrections on the next invocation and recovers only the revised answer", async () => {
    const pending: NativeStep[] = [];
    porta.next(async (agent) => {
      agent.add(answer("Original."));
      while (pending.length < 2) await agent.pause();
      for (const step of pending) agent.add(step);
      await agent.say("Revised.");
    });
    const { run, recorder } = start();
    await writing(recorder, "Original.");
    const { nativeTurnId, nativeSessionId } = idsOf(recorder);
    expect(recorder.of("accepted")[0].canSteer).toBe(true);
    const original = bodyOf("SendUserCascadeMessage");
    porta.server.intercept = (method, body) => {
      if (method !== "SendUserCascadeMessage") return;
      pending.push({
        type: STEP.user,
        status: STATUS.done,
        metadata: { isInterruptingStep: true },
        userInput: { items: body.items, media: body.media },
      });
      return {};
    };
    expect(await run.steer!(input("stale", "Wrong turn"))).toBe(false);
    const updates = [
      { ...input(nativeTurnId, ""), context: "From the user: rows only." },
      {
        ...input(nativeTurnId, "\n  Include this too.  \n"),
        images: [{ mimeType: "image/png", data: "YQ==" }],
      },
    ];
    for (const update of updates) expect(await run.steer!(update)).toBe(true);
    expect(bodyOf("SendUserCascadeMessage")).toMatchObject({
      cascadeId: nativeSessionId,
      cascadeConfig: original.cascadeConfig,
      deliveryStrategy: "MESSAGE_DELIVERY_STRATEGY_NEXT_INVOCATION",
      items: [{ text: updates[1].prompt }],
      media: [{ mimeType: "image/png", inlineData: "YQ==" }],
    });
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Revised.",
    });
    expect(recorder.of("steer_started").map((e) => e.promptId)).toEqual(
      updates.map((update) => update.promptId),
    );
    expect(JSON.stringify(recorder.of("activity"))).not.toContain("Original.");
    expect(await run.steer!(input(nativeTurnId, "Too late"))).toBe(false);
    expect(porta.server.bodiesOf("SendUserCascadeMessage")).toHaveLength(3);
    expect(porta.server.bodiesOf("CancelCascadeInvocation")).toHaveLength(0);
    await porta.restart();
    const steerKeys = updates.map(keyOfUpdate);
    const history = await porta.adapter.readSession(nativeSessionId, {
      limit: 10,
      steerKeys,
    });
    expect(history?.turns).toMatchObject([
      { id: nativeTurnId, answer: "Revised." },
    ]);
    const restored = recover({ nativeSessionId, nativeTurnId, steerKeys });
    expect(await restored.recorder.result()).toEqual({
      status: "completed",
      text: "Revised.",
    });
    expect(JSON.stringify(restored.recorder.of("activity"))).not.toContain(
      "Original.",
    );
    expect(restored.recorder.of("accepted")[0].canSteer).toBeUndefined();
    expect(await restored.run.steer!(updates[0])).toBe(false);
  });

  it("never joins a private interrupt to Porta's answer or steers a different turn", async () => {
    porta.next(hang("Still working."));
    const { run, recorder } = start();
    await writing(recorder, "Still working.");
    const { nativeTurnId, nativeSessionId } = idsOf(recorder);
    const update = input(nativeTurnId, "Public correction");
    porta.server.intercept = (method) =>
      method === "SendUserCascadeMessage" ? {} : undefined;
    expect(await run.steer!(update)).toBe(true);
    const { steps } = conversationOf(recorder);
    steps.push(
      { ...user(update.prompt), metadata: { isInterruptingStep: true } },
      answer("Public."),
      // Even identical text may only consume the receipt once.
      { ...user(update.prompt), metadata: { isInterruptingStep: true } },
      answer("Private."),
    );
    expect(await run.steer!(input(nativeTurnId, "Later"))).toBe(false);
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Public.",
    });
    expect(porta.server.bodiesOf("SendUserCascadeMessage")).toHaveLength(2);
    const history = await porta.adapter.readSession(nativeSessionId, {
      limit: 10,
      steerKeys: [keyOfUpdate(update)],
    });
    expect(history?.turns.map((t) => t.answer)).toEqual([
      "Public.",
      "Private.",
    ]);
    expect(JSON.stringify(recorder.events)).not.toContain("Private.");
  });

  it("distinguishes a refusal from a lost receipt and never retries the send", async () => {
    porta.next(hang("Still working."));
    const { run, recorder } = start();
    await writing(recorder, "Still working.");
    const { nativeTurnId } = idsOf(recorder);
    let fail = true;
    porta.server.intercept = (method) => {
      if (method !== "SendUserCascadeMessage") return undefined;
      if (fail) throw new Refusal(400, "invalid_argument", "unsupported");
      throw new Disconnect();
    };
    expect(await run.steer!(input(nativeTurnId, "Refused"))).toBe(false);
    fail = false;
    await expect(run.steer!(input(nativeTurnId, "Lost"))).rejects.toThrow();
    expect(porta.server.bodiesOf("SendUserCascadeMessage")).toHaveLength(3);
    await run.cancel();
    await recorder.result();
  });
});

describe("starting a conversation", () => {
  it("uses the address under which Antigravity knows the project", async () => {
    // Written differently from what Porta would make of the path.
    const workspaceUri = "file:///e%3A/Work/novels";
    porta.server.addConversation({ workspaceUri, title: "Older" });

    const { recorder } = await play(reply("Done."), {
      cwd: "E:\\Work\\Novels\\",
    });
    expect(bodyOf("StartCascade")).toMatchObject({
      workspaceFolderAbsoluteUri: workspaceUri,
      workspaceUris: [workspaceUri],
    });
    expect(recorder.of("session")[0].cwd).toBe("E:\\Work\\Novels\\");
  });

  it("never grants access to files in advance", async () => {
    expect(porta.adapter.capabilities.accessLevels).toEqual([]);
    await play(reply("Done."), { access: "edit" });
    for (const method of ["StartCascade", "SendUserCascadeMessage"]) {
      expect(bodyOf(method).metadata).toEqual({
        ideName: "porta",
        ideVersion: expect.any(String),
        extensionVersion: expect.any(String),
      });
    }
  });

  it("lists the models by the names that Antigravity shows", async () => {
    expect(await porta.adapter.models()).toEqual({
      models: [
        { id: "Small", name: "Small" },
        { id: "Large", name: "Large" },
      ],
      usual: "Large",
    });
  });

  it.each([
    [undefined, "MODEL_LARGE"],
    ["small", "MODEL_SMALL"],
    ["MODEL_SMALL", "MODEL_SMALL"],
  ])("with the model %s uses %s", async (model, expected) => {
    await play(reply("Done."), { model });
    expect(
      bodyOf("SendUserCascadeMessage").cascadeConfig.plannerConfig,
    ).toEqual({
      plannerTypeConfig: { conversational: {} },
      requestedModel: { model: expected },
    });
  });

  it("groups actual thinking variants and maps a saved model to the chosen effort", async () => {
    porta.server.intercept = (method) =>
      method === "GetCascadeModelConfigData"
        ? {
            clientModelConfigs: [
              {
                label: "Neon (High)",
                modelId: "neon-high",
                modelOrAlias: { model: "H" },
                isRecommended: true,
              },
              {
                label: "Neon (Low)",
                modelId: "neon-low",
                modelOrAlias: { model: "L" },
              },
              { label: "Fast", modelOrAlias: { model: "F" } },
            ],
            groupedModels: {
              neon: {
                displayName: "Neon",
                supportedThinkingLevels: [
                  { thinkingSuffix: "low", thinkingDisplayName: "Low" },
                  { thinkingSuffix: "high", thinkingDisplayName: "High" },
                  {
                    thinkingSuffix: "xhigh",
                    thinkingDisplayName: "Extra High",
                  },
                ],
              },
            },
          }
        : undefined;
    expect(await porta.adapter.models()).toEqual({
      models: [
        {
          id: "Neon (High)",
          name: "Neon",
          efforts: [
            { level: "low", name: "Low", model: "Neon (Low)" },
            { level: "high", name: "High", model: "Neon (High)" },
          ],
        },
        { id: "Fast", name: "Fast" },
      ],
      usual: "Neon (High)",
    });
    await play(reply("Done."), { model: "Neon (Low)", effort: "high" });
    expect(
      bodyOf("SendUserCascadeMessage").cascadeConfig.plannerConfig
        .requestedModel,
    ).toEqual({ model: "H" });
    const { recorder } = start({ effort: "xhigh" });
    expect((await recorder.result()).error?.message).toContain(
      'does not offer "xhigh"',
    );
    expect(porta.prompts()).toHaveLength(1);
  });

  it("names the models to choose from when it does not have one", async () => {
    const { recorder } = start({ model: "Medium" });
    expect((await recorder.result()).error?.message).toBe(
      'Antigravity has no model "Medium". Choose from: Small, Large.',
    );
    expect(porta.prompts()).toEqual([]);
  });

  it.each([
    ["porta", "full path"],
    ["/work/closed", "Open the project in Antigravity first."],
  ])("in %s says what is missing", async (cwd, message) => {
    porta.servers.length = 0;
    await porta.server.stop();
    await porta.addServer("/work/open");

    const { recorder } = start({ cwd });
    const { status, error } = await recorder.result();
    expect(status).toBe("failed");
    expect(error?.message).toContain(message);
    expect(recorder.of("session")).toEqual([]);
  });

  it("is not possible while Antigravity is not running", async () => {
    await porta.server.stop();
    const reason = {
      code: "agent_unavailable",
      message: expect.stringContaining("Start"),
    };
    expect(await porta.adapter.status()).toEqual({
      state: "unavailable",
      detail: expect.stringContaining("Start it"),
    });
    await expect(porta.adapter.listSessions({ limit: 1 })).rejects.toThrow(
      "not running",
    );
    const { recorder } = start({ nativeSessionId: randomUUID() });
    expect((await recorder.result()).error).toEqual(reason);
  });

  it("can be canceled before anything was sent", async () => {
    const { run, recorder } = start();
    await run.cancel();
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    await sleep(50);
    expect(porta.server.bodiesOf("StartCascade")).toEqual([]);
    expect(porta.prompts()).toEqual([]);
  });

  it("sends nothing when it is canceled on the way", async () => {
    const { run, recorder } = start();
    porta.server.intercept = (method) => {
      if (method === "StartCascade") void run.cancel();
      return undefined;
    };
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    await sleep(50);
    expect(porta.server.bodiesOf("StartCascade")).toHaveLength(1);
    expect(porta.prompts()).toEqual([]);
  });
});

describe("a message that is canceled before it goes out", () => {
  it("is not sent when that comes with the news of the session", async () => {
    const recorder = new RunRecorder();
    // For example because Porta could not save the session.
    const run = porta.adapter.startRun(
      {
        runId: "run_1",
        cwd: porta.cwd,
        prompt: "Review the design",
        promptId: randomUUID(),
        access: "ask",
      },
      (event) => {
        recorder.listener(event);
        if (event.type === "session") void run.cancel();
      },
    );
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    await sleep(100);
    expect(porta.prompts()).toEqual([]);
  });

  it("is not sent however late that comes", async () => {
    // Everything that Porta does between the session and the message.
    const methods = new Set<string>();
    porta.server.intercept = (method) => {
      if (recorderOfFirst.of("session")[0]) methods.add(method);
      return undefined;
    };
    const { recorder: recorderOfFirst } = start();
    await recorderOfFirst.result();
    const before = [...methods];
    before.splice(before.indexOf("SendUserCascadeMessage"));
    expect(porta.prompts()).toHaveLength(1);

    for (const held of before) {
      let isAsked = () => {};
      let goOn = () => {};
      const asked = new Promise<void>((resolve) => (isAsked = resolve));
      const paused = new Promise<void>((resolve) => (goOn = resolve));
      const { run, recorder } = start();
      porta.server.intercept = async (method) => {
        if (!recorder.of("session")[0] || method !== held) return undefined;
        isAsked();
        await paused;
        return undefined;
      };
      await asked;
      await run.cancel();
      expect(await recorder.result(), held).toEqual({
        status: "canceled",
        text: "",
      });
      goOn();
      await sleep(50);
      expect(porta.prompts(), held).toHaveLength(1);
    }
  });
});

describe("a conversation that is in use", () => {
  const isInUse = async (nativeSessionId: string) =>
    (await porta.adapter.readSession(nativeSessionId, { limit: 1 }))!.isInUse;

  it("is left alone while the agent works for somebody else", async () => {
    const { nativeSessionId } = await play(reply("One."));
    porta.next(hang("Working"));
    porta.server.write(nativeSessionId, "From the Antigravity window");
    const conversation = porta.server.conversations.get(nativeSessionId)!;
    await vi.waitFor(() => expect(conversation.steps).toHaveLength(4));

    const { recorder } = start({ nativeSessionId });
    expect((await recorder.result()).error?.code).toBe("session_busy");
    expect(porta.prompts()).toHaveLength(2);
    expect(await isInUse(nativeSessionId)).toBe(true);
  });

  it("is left alone while it waits for the human there", async () => {
    const { nativeSessionId } = await play(reply("One."));
    porta.next(askCommand);
    porta.server.write(nativeSessionId, "From the Antigravity window");
    const conversation = porta.server.conversations.get(nativeSessionId)!;
    await vi.waitFor(() =>
      expect(conversation.steps.at(-1)?.status).toBe(STATUS.waiting),
    );
    const { recorder } = start({ nativeSessionId });
    expect((await recorder.result()).error?.code).toBe("session_busy");
    expect(await isInUse(nativeSessionId)).toBe(true);
  });

  it("is left alone right after somebody wrote there", async () => {
    const { nativeSessionId } = await play(reply("One."));
    const { steps } = porta.server.conversations.get(nativeSessionId)!;
    // Antigravity still calls itself idle.
    steps.push(user("From the Antigravity window", new Date().toISOString()));
    const { recorder } = start({ nativeSessionId });
    expect((await recorder.result()).error?.code).toBe("session_busy");
    const history = await porta.adapter.readSession(nativeSessionId, {
      limit: 1,
    });
    expect(history?.turns[0].status).toBe("running");
    // Only the time ends that. So nobody may wait for news of it.
    expect(history?.isInUse).toBeUndefined();
  });

  it("takes only one of two messages that come at the same time", async () => {
    const { nativeSessionId } = await play(reply("One."));
    porta.next(reply("Two."));
    const results = await Promise.all(
      ["first", "second"].map((prompt) =>
        start({ nativeSessionId, prompt }).recorder.result(),
      ),
    );
    expect(results.map(({ text, error }) => error?.code ?? text)).toEqual([
      "Two.",
      "session_busy",
    ]);
    expect(porta.prompts()).toEqual(["Review the design", "first"]);
  });
});

describe("the message of a run", () => {
  it("is found next to one that somebody else just wrote there", async () => {
    porta.server.intercept = (method, { cascadeId, items }) => {
      if (method !== "SendUserCascadeMessage") return undefined;
      porta.server.write(cascadeId, "How is the weather?");
      setTimeout(() => porta.server.write(cascadeId, items[0].text), 40);
      return {};
    };
    porta.next(async () => {}); // Nobody answers the other one.
    const { recorder, result } = await play(reply("The design is fine."));
    expect(result).toEqual({
      status: "completed",
      text: "The design is fine.",
    });
    expect(porta.prompts()).toEqual([
      "How is the weather?",
      "Review the design",
    ]);
    expect(idsOf(recorder).nativeTurnId).toMatch(/^1-/);
  });

  it("is found even if Antigravity adds something to a long text", async () => {
    porta.server.intercept = (method, { cascadeId, items }) => {
      if (method !== "SendUserCascadeMessage") return undefined;
      porta.server.write(cascadeId, `[porta] ${items[0].text}`);
      return {};
    };
    const { result } = await play(reply("The design is fine."), {
      prompt: "Review the design of the store,\n and look for races in it.",
    });
    expect(result).toEqual({
      status: "completed",
      text: "The design is fine.",
    });
  });

  it("is waited for, however long another one was there first", async () => {
    await porta.dispose();
    // Long enough for Porta to see that nothing happens.
    porta = await AntigravityHarness.create({ server: { startMs: 100 } });
    let writeIt = () => {};
    porta.server.intercept = (method, { cascadeId, items }) => {
      if (method !== "SendUserCascadeMessage") return undefined;
      porta.server.write(cascadeId, "Something private");
      writeIt = () => porta.server.write(cascadeId, items[0].text);
      return {};
    };
    porta.next(reply("A private answer."));
    porta.next(reply("The design is fine."));
    const { recorder } = start();
    await sleep(300); // Much longer than it takes to look for the text.
    expect(recorder.of("accepted")).toEqual([]);
    writeIt();
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "The design is fine.",
    });
    expect(idsOf(recorder).nativeTurnId).toMatch(/^2-/);
  });

  it.each([
    ["another text", "Something private"],
    ["a text that a short one is part of", "Review the design with nobody"],
  ])("is never taken for one with %s", async (_name, text) => {
    await porta.dispose();
    porta = await AntigravityHarness.create({ timing: { lostMs: 400 } });
    porta.server.intercept = (method, { cascadeId }) => {
      if (method !== "SendUserCascadeMessage") return undefined;
      porta.server.write(cascadeId, text);
      return {};
    };
    const { recorder, result } = await play(reply("A private answer."));
    expect(result).toMatchObject({
      status: "interrupted",
      text: "",
      error: { message: expect.stringContaining("cannot tell") },
    });
    expect(recorder.of("accepted")).toEqual([]);
    expect(recorder.draft()).toBe("");
  });

  it("is not told by its place, which another one can take later", async () => {
    const { nativeSessionId } = await play(reply("One."));
    porta.server.undo(nativeSessionId, 0);
    porta.next(reply("A private answer."));
    porta.server.write(nativeSessionId, "Something private");
    await vi.waitFor(async () => {
      const history = await porta.adapter.readSession(nativeSessionId, {
        limit: 5,
      });
      expect(history?.turns).toMatchObject([{ answer: "A private answer." }]);
      expect(history?.turns[0].promptId).toBeUndefined();
    });
  });
});

describe("the window of the project", () => {
  const inApp = () => ({
    workspaceUri: "file:///work/app",
    title: "About the app",
    steps: [user("Hello"), answer("Hi")],
  });

  beforeEach(async () => {
    porta.servers.length = 0;
    await porta.server.stop();
  });

  it.each([1, 2])(
    "has to be open to continue, whatever %i others can read",
    async (count) => {
      const others = [];
      for (const name of ["site", "docs"].slice(0, count)) {
        others.push(await porta.addServer(`/work/${name}`));
      }
      const { id } = others[0].addConversation(inApp());

      const { recorder } = start({ nativeSessionId: id });
      const notOpen = {
        code: "agent_unavailable",
        message: expect.stringContaining("Open the project in Antigravity"),
      };
      expect((await recorder.result()).error).toMatchObject(notOpen);
      expect(others.flatMap(({ prompts }) => prompts)).toEqual([]);
      const history = await porta.adapter.readSession(id, { limit: 5 });
      expect(history?.turns).toMatchObject([{ answer: "Hi" }]);
    },
  );

  it("takes over from another one as soon as it is open", async () => {
    const id = randomUUID();
    const other = await porta.addServer("/work/site");
    other.addConversation({ ...inApp(), id });
    await porta.adapter.readSession(id, { limit: 5 });

    const own = await porta.addServer("/work/app");
    own.addConversation({ ...inApp(), id, isUnloaded: true });
    own.write(id, "From the window of the app");
    await vi.waitFor(() =>
      expect(own.conversations.get(id)).toMatchObject({
        status: "CASCADE_RUN_STATUS_IDLE",
        steps: [{}, {}, {}, { status: STATUS.done }],
      }),
    );
    const history = await porta.adapter.readSession(id, { limit: 5 });
    expect(history?.turns.at(-1)).toMatchObject({
      prompt: "From the window of the app",
      answer: "Done.",
    });
    await start({ nativeSessionId: id }).recorder.result();
    expect(own.prompts).toHaveLength(2);
    expect(other.prompts).toEqual([]);
  });

  it("offers the models, whatever another one has", async () => {
    await porta.addServer("/work/site");
    const own = await porta.addServer("/work/app", {
      models: { "Large (High)": "MODEL_37", Fast: "MODEL_18" },
    });
    const { id } = own.addConversation(inApp());
    const inConversation = { nativeSessionId: id };
    await start(inConversation).recorder.result();
    await start({ cwd: "/work/app" }).recorder.result();
    const model = "large (high)";
    await start({ ...inConversation, model }).recorder.result();
    expect(
      own
        .bodiesOf("SendUserCascadeMessage")
        .map((body) => body.cascadeConfig.plannerConfig.requestedModel.model),
    ).toEqual(["MODEL_18", "MODEL_18", "MODEL_37"]);

    const other = start({ ...inConversation, model: "Small" });
    expect((await other.recorder.result()).error?.message).toContain(
      "Choose from: Large (High), Fast.",
    );
  });

  it("is not needed next to a Language Server for all projects", async () => {
    const other = await porta.addServer("/work/site");
    await porta.server.start();
    porta.servers.push(porta.server);
    discovery.invalidate();
    const id = randomUUID();
    other.addConversation({ ...inApp(), id });
    porta.server.addConversation({ ...inApp(), id, isUnloaded: true });

    const { result } = await play(reply("Went on."), { nativeSessionId: id });
    expect(result.text).toBe("Went on.");
    expect(other.prompts).toEqual([]);
  });

  it("is not needed with a hub, whatever project that started with", async () => {
    const hub = await porta.addServer("/work/site", { isHub: true });
    const { id } = hub.addConversation(inApp());
    const { sessions } = await porta.adapter.listSessions({ limit: 5 });
    expect(sessions.map(({ title }) => title)).toEqual(["About the app"]);

    const goOn = start({ nativeSessionId: id });
    expect((await goOn.recorder.result()).status).toBe("completed");
    const begin = start({ cwd: "/work/docs" });
    expect((await begin.recorder.result()).status).toBe("completed");
    expect(hub.bodiesOf("StartCascade")).toMatchObject([
      { workspaceFolderAbsoluteUri: "file:///work/docs" },
    ]);
  });

  it("has to be open in the app that has the conversation", async () => {
    // Antigravity IDE cannot read what the hub of Antigravity has.
    const ide = await porta.addServer("/work/docs", {
      appDataDir: "antigravity-ide",
    });
    const hub = await porta.addServer("/work/site", { isHub: true });
    const { id } = ide.addConversation(inApp());
    const { recorder } = start({ nativeSessionId: id });
    expect((await recorder.result()).error).toMatchObject({
      message: expect.stringContaining("Open the project in Antigravity"),
    });
    expect([...ide.prompts, ...hub.prompts]).toEqual([]);
  });

  it("cannot be found while the app that has the conversation is closed", async () => {
    await porta.addServer("/work/site", { isHub: true });
    const goOn = async (app: string) => {
      const { id } = porta.putOnDisk(inApp(), app);
      return (await start({ nativeSessionId: id }).recorder.result()).error;
    };
    expect(await goOn("antigravity-ide")).toMatchObject({
      code: "agent_unavailable",
      message: expect.stringContaining("is not running on this machine"),
    });
    // The hub is running, so this one is damaged.
    expect(await goOn("antigravity")).toMatchObject({
      code: "session_not_found",
    });
  });

  it("starts a conversation even if there are several hubs", async () => {
    await porta.addServer("/work/site", { isHub: true });
    const own = await porta.addServer("/work/app", { isHub: true });
    const { recorder } = start({ cwd: "/work/app" });
    expect((await recorder.result()).status).toBe("completed");
    expect(own.prompts).toHaveLength(1);
  });

  it("starts a conversation in the hub, not in a window without a project", async () => {
    const window = await porta.addServer("/work/docs", { workspaceUris: [] });
    const hub = await porta.addServer("/work/site", { isHub: true });
    const { recorder } = start({ cwd: "/work/app" });
    expect((await recorder.result()).status).toBe("completed");
    expect(hub.prompts).toHaveLength(1);
    expect(window.prompts).toEqual([]);
  });

  it("is the one that has the conversation when there are two", async () => {
    // Antigravity and Antigravity IDE keep their conversations apart.
    const empty = await porta.addServer("/work/app");
    const own = await porta.addServer("/work/app");
    const { id } = own.addConversation(inApp());
    for (const count of [1, 2]) {
      const { recorder } = start({ nativeSessionId: id });
      expect((await recorder.result()).status).toBe("completed");
      expect(own.prompts).toHaveLength(count);
    }
    expect(empty.bodiesOf("GetCascadeTrajectory")).toEqual([]);
  });
});

describe("the work of the agent", () => {
  it("is shown apart from the answer, each change once", async () => {
    const { recorder, result } = await play(async (agent) => {
      agent.add({
        type: STEP.response,
        status: STATUS.done,
        plannerResponse: {
          modifiedResponse: "I look at the file first.",
          thinking: "Where is it?",
          thinkingDuration: "1.5s",
        },
      });
      await agent.pause();
      agent.add({
        type: "CORTEX_STEP_TYPE_VIEW_FILE",
        status: STATUS.done,
        viewFile: { absolutePathUri: "file:///work/a.ts" },
      });
      agent.add({
        type: "CORTEX_STEP_TYPE_MCP_TOOL",
        status: STATUS.done,
        metadata: {
          toolCall: { name: "search_docs" },
          toolSummary: "Searched the docs",
        },
      });
      const update = agent.add({
        type: STEP.command,
        status: STATUS.running,
        runCommand: { commandLine: "make", commandId: "c1" },
      });
      await agent.pause(40);
      update({ status: STATUS.done });
      agent.add({
        type: "CORTEX_STEP_TYPE_COMMAND_STATUS",
        status: STATUS.done,
        commandStatus: {
          commandId: "c1",
          status: STATUS.done,
          combined: `first ${"x".repeat(30_000)} last`,
        },
      });
      await agent.say("The file is fine.");
    });

    expect(result).toEqual({ status: "completed", text: "The file is fine." });
    const last = new Map(
      recorder.of("activity").map(({ id, item }) => [id, item]),
    );
    expect([...last]).toMatchObject([
      [
        "step-1",
        {
          kind: "agent_message",
          text: "I look at the file first.",
          reasoning: "Where is it?",
          reasoningDuration: "1.5s",
          plan: "Where is it?",
        },
      ],
      ["step-2", { kind: "tool", summary: "Viewed **a\\.ts**" }],
      ["step-3", { kind: "tool", summary: "Searched the docs" }],
      ["step-4", { kind: "command", command: "make", status: "done" }],
    ]);
    const command = last.get("step-4")!;
    const output = command.kind === "command" ? command.output! : "";
    expect(output).toMatch(/^first x+\n\n\[Porta left out .+\]\n\nx+ last$/);
    expect(output.length).toBeLessThan(21_000);

    const all = recorder.of("activity").map((event) => JSON.stringify(event));
    expect(new Set(all).size).toBe(all.length);
  });

  it("does not include what was there before", async () => {
    const { nativeSessionId } = await play({
      kind: "command",
      command: "make old",
      output: "",
      text: "Old answer.",
    });
    const { recorder, result } = await play(
      { kind: "command", command: "make new", output: "", text: "New answer." },
      { nativeSessionId },
    );
    expect(result.text).toBe("New answer.");
    expect(recorder.draft()).toBe("New answer.");
    const activity = JSON.stringify(recorder.of("activity"));
    expect(activity).toContain("make new");
    expect(activity).not.toContain("make old");
  });

  it("is shown while it goes on, also after other messages", async () => {
    const { nativeSessionId } = await play(reply("One."));
    await play(reply("Two."), { nativeSessionId });
    porta.next(async (agent) => {
      const update = agent.add({
        type: STEP.command,
        status: STATUS.running,
        runCommand: { commandLine: "make" },
      });
      await recorder.until(() => recorder.of("activity")[0]);
      update({ status: STATUS.done });
      await recorder.until(() => recorder.of("activity")[1]);
      const write = agent.add({
        ...answer("It is "),
        status: STATUS.generating,
      });
      await writing(recorder, "It is ");
      write(answer("It is built."));
    });
    const { recorder } = start({ nativeSessionId });
    expect((await recorder.result()).text).toBe("It is built.");
    expect(recorder.of("activity").map(({ item }) => item.status)).toEqual([
      "running",
      "done",
    ]);
  });

  /** Words that come with a tool, or before one. */
  const interim = (text: string, name = "run_command"): NativeStep => ({
    ...answer(text),
    plannerResponse: { modifiedResponse: text, toolCalls: [{ name }] },
  });

  it("has what the agent writes on the way as a step, not as its answer", async () => {
    porta.next(async (agent) => {
      const write = agent.add({
        ...interim("I look "),
        status: STATUS.generating,
      });
      await writing(recorder, "I look ");
      write(answer("I look first."));
      await writing(recorder, "I look first.");
      const update = agent.add({
        type: STEP.command,
        status: STATUS.running,
        runCommand: { commandLine: "ls" },
      });
      await writing(recorder, "");
      update({ status: STATUS.done });
      await agent.say("It is fine.");
    });
    const { recorder } = start();
    expect((await recorder.result()).text).toBe("It is fine.");
    expect(recorder.of("activity").map(({ id, item }) => [id, item])).toEqual([
      ["step-1", expect.objectContaining({ text: "I look first." })],
      ["step-2", expect.objectContaining({ status: "running" })],
      ["step-2", expect.objectContaining({ status: "done" })],
    ]);
  });

  it("does not make an answer of it when somebody stops the agent", async () => {
    porta.next(async (agent) => {
      agent.add(interim("I look first."));
      await agent.pause(60_000);
    });
    const { run, recorder } = start();
    await recorder.until(() => recorder.of("activity")[0]);
    await run.cancel();
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
  });

  it("keeps the last words as the answer, even if they came with a tool", async () => {
    const { result } = await play(async (agent) => {
      agent.add(interim("It is fine.", "update_steps"));
      agent.add({ type: STEP.response, status: STATUS.done });
    });
    expect(result).toEqual({ status: "completed", text: "It is fine." });
  });

  it("only treats an exhausted model as quota at a terminal provider error", async () => {
    const message =
      "You have exhausted your capacity on this model. Quota resets at 2030-01-01T00:00:00Z";
    const reply = await play(async (agent) => {
      await agent.say(message);
    });
    expect(reply.result.status).toBe("completed");
    const { result } = await play(async (agent) => {
      agent.add({
        type: "CORTEX_STEP_TYPE_ERROR_MESSAGE",
        status: STATUS.done,
        errorMessage: { error: { userErrorMessage: message } },
      });
    });
    expect(result.error).toEqual({
      code: "quota_exhausted",
      message,
      resetAt: "2030-01-01T00:00:00.000Z",
    });
  });

  it("does not transfer work for a per-minute throttle", async () => {
    const { result } = await play(async (agent) => {
      agent.add({
        type: "CORTEX_STEP_TYPE_ERROR_MESSAGE",
        status: STATUS.done,
        errorMessage: {
          error: { userErrorMessage: "Quota exceeded for requests per minute" },
        },
      });
    });
    expect(result.error?.code).toBe("agent_error");
  });

  it("does not take away the answer when nothing to show follows, or an error", async () => {
    const { recorder, result } = await play(async (agent) => {
      agent.add(answer("It is fine."));
      agent.add({ type: "CORTEX_STEP_TYPE_CHECKPOINT", status: STATUS.done });
      await agent.pause();
      agent.add({
        type: "CORTEX_STEP_TYPE_ERROR_MESSAGE",
        status: STATUS.done,
        errorMessage: { error: { userErrorMessage: "Overloaded" } },
      });
    });
    expect(result).toMatchObject({ status: "failed", text: "It is fine." });
    expect(recorder.of("draft")).toHaveLength(1);
  });

  it("is followed over more steps than one look at them shows", async () => {
    const { recorder, result } = await play(async (agent) => {
      for (let count = 0; count < 60; count++) {
        agent.add({
          type: "CORTEX_STEP_TYPE_VIEW_FILE",
          status: STATUS.done,
          viewFile: { absolutePathUri: `file:///work/${count}.ts` },
        });
        if (count % 7 === 0) await agent.pause(5);
      }
      await agent.say("Read them all.");
    });
    expect(result.text).toBe("Read them all.");
    const shown = recorder
      .of("activity")
      .map(({ item }) => (item.kind === "tool" ? item.summary : ""));
    expect(shown).toEqual(
      Array.from({ length: 60 }, (_, count) => `Viewed **${count}\\.ts**`),
    );
  });

  describe("among steps that do not fit into one response", () => {
    /** Two together are too much. */
    const picture = "x".repeat(3_000_000);
    const look = {
      type: "CORTEX_STEP_TYPE_VIEW_FILE",
      status: STATUS.done,
      viewFile: { content: picture },
    } as NativeStep;

    it("shows the request at its end", async () => {
      porta.next(async (agent) => {
        for (let count = 0; count < 3; count++) agent.add(look);
        const { update } = await agent.ask({
          type: STEP.command,
          runCommand: { proposedCommandLine: "make" },
        });
        update({ status: STATUS.done });
        await agent.say("Built it.");
      });
      const { run, recorder } = start();
      const { id, subject } = await recorder.approval();
      expect(subject).toBe("make");
      await run.respond(id, { optionId: "allow" });
      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "Built it.",
      });
    });

    it("is found after messages that have pictures", async () => {
      const message = {
        ...user("Look at this"),
        userInput: {
          items: [{ text: "Look at this" }],
          media: [{ mimeType: "image/png", inlineData: picture }],
        },
      };
      const { id } = porta.server.addConversation({
        steps: [message, answer("I see."), message, answer("I see.")],
      });
      const { result } = await play(reply("A fine design."), {
        nativeSessionId: id,
      });
      expect(result).toEqual({ status: "completed", text: "A fine design." });
    });
  });
});

describe("a request of the agent", () => {
  it("closes when the human answers it in Antigravity", async () => {
    porta.next(askCommand);
    const { run, recorder } = start();
    const { id } = await recorder.approval();
    porta.server.answer(conversationOf(recorder).id, {
      permission: { allow: true },
    });

    expect((await recorder.result()).text).toBe("Built it.");
    expect(recorder.of("approval_closed")).toEqual([
      { type: "approval_closed", approvalId: id },
    ]);
    await expect(run.respond(id, { optionId: "allow" })).rejects.toThrow(
      "no longer open",
    );
  });

  it("does not close when Porta passed the answer on", async () => {
    porta.next(askCommand);
    const { run, recorder } = start();
    await run.respond((await recorder.approval()).id, { optionId: "allow" });
    await recorder.result();
    expect(recorder.of("approval_closed")).toEqual([]);
    expect(recorder.of("approval")).toHaveLength(1);
  });

  it("ends the run soon when the agent stops after it", async () => {
    await porta.dispose();
    porta = await AntigravityHarness.create({ timing: { heartbeatMs: 100 } });
    porta.next(async (agent) => {
      const { update } = await agent.ask({
        type: STEP.command,
        runCommand: { proposedCommandLine: "make" },
      });
      update({ status: STATUS.canceled });
      agent.conversation.status = "CASCADE_RUN_STATUS_IDLE";
    });
    const { recorder } = start();
    await recorder.approval();
    await sleep(300); // Porta has slowed down in the meantime.
    porta.server.answer(conversationOf(recorder).id, {
      permission: { allow: false },
    });
    expect((await recorder.result()).status).toBe("canceled");
  });

  it("waits as long as it takes, whatever Antigravity calls that", async () => {
    await porta.dispose();
    porta = await AntigravityHarness.create({
      server: { waitingStatus: "CASCADE_RUN_STATUS_RUNNING" },
      timing: { lostMs: 300 },
    });
    porta.next(askCommand);
    const { run, recorder } = start();
    const { id } = await recorder.approval();
    await sleep(700);
    expect(recorder.of("finished")).toEqual([]);
    await run.respond(id, { optionId: "deny" });
    expect((await recorder.result()).text).toBe("Did not build it.");
  });

  it("can be answered again after the answer did not get through", async () => {
    porta.next(askCommand);
    const { run, recorder } = start();
    const { id } = await recorder.approval();
    porta.server.intercept = (method) => {
      if (method !== "HandleCascadeUserInteraction") return undefined;
      porta.server.intercept = undefined;
      throw new Refusal(500, "internal", "try later");
    };

    await expect(run.respond(id, { optionId: "allow" })).rejects.toMatchObject({
      code: "agent_error",
      message: "Antigravity reported an error: try later",
    });
    expect(recorder.of("approval_closed")).toEqual([]);
    await run.respond(id, { optionId: "allow" });
    expect((await recorder.result()).text).toBe("Built it.");
  });

  it("closes with the answer that arrived although its receipt was lost", async () => {
    let goOn = () => {};
    const waiting = new Promise<void>((resolve) => (goOn = resolve));
    porta.next(async (agent) => {
      const { update } = await agent.ask({
        type: STEP.command,
        runCommand: { proposedCommandLine: "make" },
      });
      update({ status: STATUS.done });
      await waiting;
      await agent.say("Built it.");
    });
    const { run, recorder } = start();
    const { id } = await recorder.approval();
    const conversation = conversationOf(recorder);
    let isTaken = false;
    porta.server.intercept = (method) => {
      if (method !== "HandleCascadeUserInteraction") return undefined;
      if (!isTaken)
        porta.server.answer(conversation.id, { permission: { allow: true } });
      isTaken = true;
      throw new Disconnect();
    };

    await expect(run.respond(id, { optionId: "allow" })).rejects.toMatchObject({
      code: "agent_unavailable",
    });
    goOn();
    expect((await recorder.result()).text).toBe("Built it.");
    expect(recorder.of("approval_closed")).toEqual([
      {
        type: "approval_closed",
        approvalId: id,
        response: { optionId: "allow" },
      },
    ]);
  });

  it.each<[string, Error, ApprovalResponse | undefined]>([
    ["lost", new Disconnect(), { optionId: "allow" }],
    ["refused", new Refusal(400, "invalid_argument", "too late"), undefined],
  ])(
    "stays closed when the agent went on before the answer was %s",
    async (_name, failure, response) => {
      porta.next(async (agent) => {
        const { update } = await agent.ask({
          type: STEP.command,
          runCommand: { proposedCommandLine: "make" },
        });
        update({ status: STATUS.done });
        await agent.say("Built it.");
        // The end would close the request as well.
        await agent.pause(60_000);
      });
      const { run, recorder } = start();
      const { id } = await recorder.approval();
      const conversation = conversationOf(recorder);
      porta.server.intercept = async (method) => {
        if (method !== "HandleCascadeUserInteraction") return undefined;
        const isWaiting = conversation.steps.some(
          ({ status }) => status === STATUS.waiting,
        );
        if (isWaiting)
          porta.server.answer(conversation.id, { permission: { allow: true } });
        await recorder.until(() => recorder.draft() || undefined);
        throw failure;
      };

      const refused = expect(run.respond(id, { optionId: "allow" }));
      await refused.rejects.toThrow();
      expect(recorder.of("approval_closed")).toEqual([
        { type: "approval_closed", approvalId: id, response },
      ]);
    },
  );

  it("comes back when the answer had no effect", async () => {
    porta.next(askCommand);
    const { run, recorder } = start();
    const { id } = await recorder.approval();
    porta.server.intercept = (method) =>
      method === "HandleCascadeUserInteraction" ? {} : undefined;
    await run.respond(id, { optionId: "allow" });
    porta.server.intercept = undefined;

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6_000 });
    await recorder.until(() => recorder.of("approval")[1]);
    expect(recorder.of("approval")[1].request.id).toBe(id);
    await run.respond(id, { optionId: "allow" });
    expect((await recorder.result()).text).toBe("Built it.");
  });

  describe("that another one replaced in the meantime", () => {
    const OTHER = "rm -r build";
    let recorder: RunRecorder;
    let run: ReturnType<typeof start>["run"];
    let conversation: FakeConversation;

    /** The human takes the message back in Antigravity and writes another. */
    const replaceIt = async (command: string) => {
      porta.server.undo(conversation.id, 0);
      porta.next({ ...askCommand, command });
      porta.server.write(conversation.id, "Something else");
      await vi.waitFor(() =>
        expect(conversation.steps.at(-1)?.status).toBe(STATUS.waiting),
      );
    };

    beforeEach(async () => {
      await porta.dispose();
      // Porta looks so rarely that it does not notice by itself.
      porta = await AntigravityHarness.create({
        timing: { activeMs: 300, heartbeatMs: 300, minActiveMs: 0 },
      });
      porta.next(askCommand);
      ({ run, recorder } = start());
      await recorder.approval();
      conversation = conversationOf(recorder);
    });

    it.each([
      ["another command", OTHER],
      ["the same command for another message", "make"],
    ])("does not pass the answer on to %s", async (_name, command) => {
      const { id } = await recorder.approval();
      await replaceIt(command);
      await expect(run.respond(id, { optionId: "allow" })).rejects.toThrow(
        "not open any more",
      );
      expect(porta.server.bodiesOf("HandleCascadeUserInteraction")).toEqual([]);
      expect(conversation.steps.at(-1)?.status).toBe(STATUS.waiting);
      expect(await recorder.result()).toMatchObject({
        status: "canceled",
        notice: expect.stringContaining("no longer in the conversation"),
      });
    });

    it("asks the human again when the same step asks for more", async () => {
      const { id } = await recorder.approval();
      conversation.steps.at(-1)!.runCommand!.proposedCommandLine = OTHER;
      await expect(run.respond(id, { optionId: "allow" })).rejects.toThrow(
        "not open any more",
      );
      const second = await recorder.until(() => recorder.of("approval")[1]);
      expect(second.request.subject).toBe(OTHER);
      expect(recorder.of("approval_closed")).toEqual([
        { type: "approval_closed", approvalId: id },
      ]);
      await run.respond(second.request.id, { optionId: "allow" });
      expect((await recorder.result()).text).toBe("Built it.");
    });
  });

  it("refuses an answer that does not fit", async () => {
    porta.next(askCommand);
    const { run, recorder } = start();
    const { id } = await recorder.approval();
    await expect(run.respond(id, { optionId: "always" })).rejects.toMatchObject(
      { code: "agent_error" },
    );
    await run.cancel();
  });

  it.each<[string, string, NativeStep]>([
    [
      "Porta does not know it",
      "Open a page in the browser",
      {
        type: "CORTEX_STEP_TYPE_BROWSER_SUBAGENT",
        metadata: { toolSummary: "Open a page in the browser" },
      },
    ],
    [
      "Antigravity does not say where the answer goes",
      "make",
      {
        type: STEP.command,
        metadata: { sourceTrajectoryStepInfo: undefined },
        runCommand: { proposedCommandLine: "make" },
      },
    ],
  ])("is shown even when %s", async (_name, subject, step) => {
    porta.next(async (agent) => {
      const { update } = await agent.ask(step);
      update({ status: STATUS.done });
      await agent.say("Done.");
    });
    const { recorder } = start();
    expect(await recorder.approval()).toMatchObject({
      title: "Antigravity is waiting for your answer:",
      subject,
      options: [],
    });
    porta.server.answer(conversationOf(recorder).id, {});
    expect((await recorder.result()).text).toBe("Done.");
    expect(recorder.of("approval_closed")).toHaveLength(1);
  });

  it("is withdrawn when the run is canceled", async () => {
    porta.next(askCommand);
    const { run, recorder } = start();
    const { id } = await recorder.approval();
    await run.cancel();
    expect((await recorder.result()).status).toBe("canceled");
    await expect(run.respond(id, { optionId: "allow" })).rejects.toThrow();
    expect(recorder.of("activity").at(-1)?.item.status).toBe("canceled");
  });
});

describe("a step that cannot be sent", () => {
  it("does not end the run, although it hides the message", async () => {
    const { recorder, result } = await play(async (agent) => {
      await printBytes(agent);
      await agent.say("It is a shopping list.");
    });
    expect(result).toEqual({
      status: "completed",
      text: "It is a shopping list.",
    });
    expect(recorder.of("activity").at(-1)?.item).toMatchObject({
      command: "type notes.txt",
      status: "done",
    });
  });

  it("does not bring back a request that was answered", async () => {
    let finish = () => {};
    porta.next(async (agent) => {
      await printBytes(agent, true);
      await new Promise<void>((resolve) => (finish = resolve));
      await agent.say("It is a shopping list.");
    });
    const { run, recorder } = start();
    const { id } = await recorder.approval();
    await run.respond(id, { optionId: "allow" });
    const conversation = conversationOf(recorder);
    await vi.waitFor(() => expect(conversation.brokenStep).toBe(2));
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6_000 });
    await sleep(60);
    finish();

    expect((await recorder.result()).text).toBe("It is a shopping list.");
    expect(recorder.of("approval")).toHaveLength(1);
    expect(recorder.of("approval_closed")).toEqual([]);
  });

  it("leaves a later request open", async () => {
    porta.next(async (agent) => {
      await printBytes(agent);
      const { update } = await agent.ask({
        type: STEP.command,
        metadata: agent.call("run_command"),
        runCommand: { proposedCommandLine: "make" },
      });
      update({ status: STATUS.done });
      await agent.say("Built it.");
    });
    const first = start();
    const { id, subject } = await first.recorder.approval();
    expect(subject).toBe("make");
    await sleep(300);
    expect(first.recorder.of("approval_closed")).toEqual([]);

    // Not even a restart of Porta changes that.
    await porta.restart();
    const { run, recorder } = recover(idsOf(first.recorder));
    expect((await recorder.approval()).id).toBe(id);
    await run.respond(id, { optionId: "allow" });
    expect((await recorder.result()).text).toBe("Built it.");
  });

  it("does not touch the steps after it", async () => {
    let finish = () => {};
    porta.next(async (agent) => {
      const { steps } = agent.conversation;
      agent.call("run_command");
      const update = agent.add({
        type: STEP.command,
        status: STATUS.running,
        runCommand: { commandLine: "type notes.txt" },
      });
      finish = () => {
        agent.conversation.brokenStep = steps.length - 2;
        update({ status: STATUS.done });
      };
      const asked = await agent.ask({
        type: STEP.command,
        runCommand: { proposedCommandLine: "make" },
      });
      asked.update({ status: STATUS.done });
      await agent.say("Built it.");
    });
    const { run, recorder } = start();
    const { id } = await recorder.approval();
    finish();
    await sleep(60);
    await run.respond(id, { optionId: "allow" });
    expect((await recorder.result()).text).toBe("Built it.");
    expect(recorder.of("approval")).toHaveLength(1);
    expect(recorder.of("approval_closed")).toEqual([]);
  });

  it("does not hide that the next message was written", async () => {
    porta.next(async (agent) => {
      await agent.say("My answer.");
      agent.server.write(agent.conversation.id, "Another question");
      await agent.pause(60_000);
    });
    porta.next(async (agent) => {
      await agent.say("Another answer.");
      await agent.pause(60_000);
    });
    const { recorder } = start();
    await recorder.until(() => recorder.of("accepted")[0]);
    const conversation = conversationOf(recorder);
    porta.server.intercept = (method) => {
      const isSeen =
        method === "GetCascadeTrajectorySteps" &&
        conversation.steps.length === 3;
      if (isSeen) setImmediate(() => (conversation.brokenStep = 2));
      return undefined;
    };
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "My answer.",
    });
  });

  it("does not make text out of what nobody can read to the end", async () => {
    const { result } = await play(async (agent) => {
      agent.add({
        type: STEP.response,
        status: STATUS.generating,
        plannerResponse: { modifiedResponse: "I look at the" },
      });
      await agent.pause(40);
      agent.conversation.brokenStep = 1;
      await agent.pause(40);
    });
    expect(result).toMatchObject({
      status: "interrupted",
      text: "I look at the",
      error: { code: "unfinished" },
    });
  });

  it("does not make the conversation look free", async () => {
    const { nativeSessionId } = await play(reply("One."));
    porta.next(async (agent) => {
      await printBytes(agent);
      await agent.ask({ type: STEP.command });
    });
    porta.server.write(nativeSessionId, "From the Antigravity window");
    const conversation = porta.server.conversations.get(nativeSessionId)!;
    await vi.waitFor(() =>
      expect(conversation.steps.at(-1)?.status).toBe(STATUS.waiting),
    );
    expect(conversation.status).toBe("CASCADE_RUN_STATUS_IDLE");

    const { recorder } = start({ nativeSessionId });
    expect((await recorder.result()).error?.code).toBe("session_busy");
    const history = await porta.adapter.readSession(nativeSessionId, {
      limit: 5,
    });
    expect(history?.session.activity).toBe("running");
  });

  it.each(["goes on", "is over"])(
    "does not hide a run that %s after a restart of Porta",
    async (state) => {
      let finish = () => {};
      porta.next(async (agent) => {
        await printBytes(agent);
        if (state === "goes on") {
          await new Promise<void>((resolve) => (finish = resolve));
        }
        await agent.say("It is a shopping list.");
      });
      const first = start();
      await first.recorder.until(() => first.recorder.of("accepted")[0]);
      await porta.restart();
      const conversation = conversationOf(first.recorder);
      await vi.waitFor(() => {
        expect(conversation.brokenStep).toBe(2);
        if (state === "is over") {
          expect(conversation.status).toBe("CASCADE_RUN_STATUS_IDLE");
        }
      });

      const { recorder } = recover(idsOf(first.recorder));
      await sleep(50);
      finish();
      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "It is a shopping list.",
      });
    },
  );

  it("does not make a run wait for the one after it", async () => {
    const { recorder: before, ...first } = await play(async (agent) => {
      await printBytes(agent);
      await agent.say("It is a shopping list.");
    });
    porta.next(hang("Working"));
    porta.server.write(first.nativeSessionId, "Another question");
    await vi.waitFor(() =>
      expect(conversationOf(before).status).toBe("CASCADE_RUN_STATUS_RUNNING"),
    );
    await porta.restart();
    const { recorder } = recover(first);
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "It is a shopping list.",
    });
  });
});

describe("the end of a run", () => {
  it.each([
    [
      "stops the agent in Antigravity",
      (id: string) => porta.server.cancel(id),
      { status: "canceled", notice: "It was stopped in Antigravity." },
    ],
    [
      "takes the message back in Antigravity",
      (id: string) => porta.server.undo(id, 0),
      {
        status: "canceled",
        notice: expect.stringContaining("no longer in the conversation"),
      },
    ],
  ])("comes when the human %s", async (_name, act, expected) => {
    porta.next(hang("Half an ans"));
    const { recorder } = start();
    await writing(recorder, "Half an ans");
    act(conversationOf(recorder).id);
    expect(await recorder.result()).toEqual({
      text: "Half an ans",
      ...expected,
    });
  });

  it("comes when another message takes the place of this one", async () => {
    porta.next(hang("Half an ans"));
    const { recorder } = start();
    await writing(recorder, "Half an ans");
    const { id } = conversationOf(recorder);
    porta.server.undo(id, 0);
    porta.next(hang("Working on something else"));
    porta.server.write(id, "Something else");
    expect(await recorder.result()).toMatchObject({
      status: "canceled",
      text: "Half an ans",
    });
    expect(recorder.draft()).toBe("Half an ans");
  });

  it("comes without the work of another message in the place of a long one", async () => {
    const work =
      (count: number, text: string): FakeWork =>
      async (agent) => {
        for (let index = 0; index < count; index++) {
          agent.add({
            type: STEP.command,
            status: STATUS.done,
            runCommand: { commandLine: `${text} ${index}` },
          });
        }
        await agent.say(text);
        await agent.pause(60_000);
      };
    porta.next(work(30, "Mine"));
    const { recorder } = start();
    await writing(recorder, "Mine");
    const { id } = conversationOf(recorder);
    porta.server.undo(id, 0);
    porta.next(work(40, "Private"));
    porta.server.write(id, "Something private");
    expect(await recorder.result()).toMatchObject({
      status: "canceled",
      text: "Mine",
      notice: expect.stringContaining("no longer in the conversation"),
    });
    expect(JSON.stringify(recorder.events)).not.toContain("Private");
  });

  it.each([
    ["an answer", "completed", (agent: FakeAgent) => agent.say("My answer.")],
    [
      "no answer",
      "interrupted",
      async (agent: FakeAgent) => void agent.call("view_file"),
    ],
  ])(
    "comes with the next message in Antigravity after %s",
    async (_name, status, work) => {
      porta.next(async (agent) => {
        await work(agent);
        agent.server.write(agent.conversation.id, "Another question");
        await agent.pause(60_000);
      });
      // The run does not wait for the end of this one.
      porta.next(hang("Working on it"));
      const { recorder } = start();
      const result = await recorder.result();
      expect(result.status).toBe(status);
      expect(result.text).toBe(status === "completed" ? "My answer." : "");
    },
  );

  it("says when the agent stopped without an answer", async () => {
    const { result } = await play(async (agent) => {
      agent.call("run_command");
    });
    expect(result).toMatchObject({
      status: "interrupted",
      error: { code: "unfinished" },
    });
  });

  it.each([
    [{ errorMessage: { error: { shortError: "Quota exceeded" } } }, "Quota"],
    [{ error: { userErrorMessage: "Log in again" } }, "Log in again"],
    [{}, "reported an error"],
  ])("reports the error %j", async (fields, message) => {
    const { result } = await play(async (agent) => {
      agent.add({ type: STEP.error, status: STATUS.done, ...fields });
    });
    expect(result.status).toBe("failed");
    expect(result.error?.message).toContain(message);
  });

  it("says once why an answer breaks off, and keeps what there is", async () => {
    const { recorder, result } = await play(async (agent) => {
      agent.add({
        type: STEP.response,
        status: STATUS.failed,
        plannerResponse: {
          modifiedResponse: "Half an ans",
          thinking: "Let me see.",
        },
        error: { userErrorMessage: "Overloaded" },
      });
    });
    expect(result).toEqual({
      status: "failed",
      text: "Half an ans",
      error: { code: "agent_error", message: "Overloaded" },
    });
    expect(recorder.of("activity").map(({ item }) => item)).toEqual([
      expect.not.objectContaining({ error: expect.anything() }),
    ]);
  });

  it("goes on after a tool that failed", async () => {
    const { result } = await play(async (agent) => {
      agent.add({
        type: "CORTEX_STEP_TYPE_VIEW_FILE",
        status: STATUS.failed,
        viewFile: { absolutePathUri: "file:///work/none.ts" },
        error: { shortError: "no such file" },
      });
      await agent.pause();
      await agent.say("There is no such file.");
    });
    expect(result).toMatchObject({
      status: "completed",
      text: "There is no such file.",
    });
  });

  it("waits for the text that is written last", async () => {
    const { result } = await play(async (agent) => {
      const update = agent.add(answer("Almost"));
      await agent.pause(60);
      update({ plannerResponse: { modifiedResponse: "Almost all of it." } });
    });
    expect(result.text).toBe("Almost all of it.");
  });

  it("includes what was written after the last look at the steps", async () => {
    let writeTheRest = () => {};
    porta.server.intercept = (method) => {
      if (method === "GetCascadeTrajectory") writeTheRest();
      return undefined;
    };
    const { result } = await play(async (agent) => {
      const update = agent.add(answer("Almost"));
      writeTheRest = () => {
        update({ plannerResponse: { modifiedResponse: "Almost all of it." } });
        agent.conversation.status = "CASCADE_RUN_STATUS_IDLE";
      };
      await agent.pause(100);
    });
    expect(result.text).toBe("Almost all of it.");
  });

  it("does not come before the agent has started", async () => {
    const { result } = await play(async (agent) => {
      agent.conversation.status = "CASCADE_RUN_STATUS_IDLE";
      await agent.pause(120);
      agent.conversation.status = "CASCADE_RUN_STATUS_RUNNING";
      await agent.say("Took a moment.");
    });
    expect(result).toEqual({ status: "completed", text: "Took a moment." });
  });
});

describe("canceling", () => {
  it("does not take text that was cut off for an answer", async () => {
    porta.next(async (agent) => {
      const update = agent.add({
        type: STEP.response,
        status: STATUS.generating,
        plannerResponse: { modifiedResponse: "Half an ans" },
      });
      await agent.pause(60_000).catch(() => update({ status: STATUS.done }));
    });
    const { run, recorder } = start();
    await writing(recorder, "Half an ans");
    await run.cancel();
    expect(await recorder.result()).toEqual({
      status: "canceled",
      text: "Half an ans",
    });
  });

  it("asks again while the agent goes on, but not all the time", async () => {
    let refused = 0;
    porta.server.intercept = (method) => {
      if (method !== "CancelCascadeInvocation" || ++refused > 2)
        return undefined;
      return {};
    };
    porta.next(hang("Working"));
    const { run, recorder } = start();
    await writing(recorder, "Working");
    await run.cancel();
    expect(await recorder.result()).toEqual({
      status: "canceled",
      text: "Working",
    });
    expect(porta.server.bodiesOf("CancelCascadeInvocation")).toHaveLength(3);
  });

  describe("while Antigravity does not react", () => {
    beforeEach(async () => {
      await porta.dispose();
      porta = await AntigravityHarness.create({ timing: { cancelMs: 400 } });
    });

    it("ends after a while", async () => {
      porta.server.intercept = (method) =>
        method === "CancelCascadeInvocation" ? {} : undefined;
      porta.next(hang("Working"));
      const { run, recorder } = start();
      await writing(recorder, "Working");
      await run.cancel();
      expect(await recorder.result()).toEqual({
        status: "interrupted",
        text: "Working",
        error: NOT_CONFIRMED,
      });
      const { length } = porta.server.bodiesOf("CancelCascadeInvocation");
      expect(length).toBeGreaterThan(1);
      expect(length).toBeLessThan(10);
    });

    it("does not claim success when nothing answers", async () => {
      porta.next(hang("Working"));
      const { run, recorder } = start();
      await writing(recorder, "Working");
      porta.server.intercept = () => {
        throw new Disconnect();
      };
      await run.cancel();
      expect(await recorder.result()).toEqual({
        status: "interrupted",
        text: "Working",
        error: NOT_CONFIRMED,
      });
    });

    it("does not claim success when nobody knows whether it began", async () => {
      porta.server.intercept = (method) => {
        if (method === "SendUserCascadeMessage") throw new Disconnect();
        return undefined;
      };
      const { run, recorder } = start();
      await vi.waitFor(() =>
        expect(porta.server.bodiesOf("SendUserCascadeMessage")).toHaveLength(1),
      );
      await run.cancel();
      expect(await recorder.result()).toEqual({
        status: "interrupted",
        text: "",
        error: NOT_CONFIRMED,
      });
    });
  });

  it("is done when Antigravity refuses the message in the meantime", async () => {
    let refuse = () => {};
    const waiting = new Promise<void>((resolve) => (refuse = resolve));
    porta.server.intercept = async (method) => {
      if (method !== "SendUserCascadeMessage") return undefined;
      await waiting;
      throw new Refusal(500, "unknown", "out of quota");
    };
    const { run, recorder } = start();
    await vi.waitFor(() =>
      expect(porta.server.bodiesOf("SendUserCascadeMessage")).toHaveLength(1),
    );
    await run.cancel();
    refuse();
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
  });

  describe("after somebody else has gone on in the conversation", () => {
    let recorder: RunRecorder;
    let run: ReturnType<typeof start>["run"];
    let conversation: FakeConversation;

    beforeEach(async () => {
      await porta.dispose();
      // Porta looks so rarely that it does not notice by itself.
      porta = await AntigravityHarness.create({
        timing: { activeMs: 300, heartbeatMs: 300, minActiveMs: 0 },
      });
    });

    const goOn = async (text: string) => {
      porta.next(hang(text));
      porta.server.write(conversation.id, "From the Antigravity window");
      await vi.waitFor(() =>
        expect(conversation.steps.at(-1)?.plannerResponse).toEqual({
          modifiedResponse: text,
        }),
      );
    };
    const isUndisturbed = () => {
      expect(porta.server.bodiesOf("CancelCascadeInvocation")).toEqual([]);
      expect(conversation.steps.at(-1)?.status).toBe(STATUS.generating);
    };
    /** The agent is done, but Porta has only seen it begin. */
    const finishUnseen = async () => {
      let finish = () => {};
      const waiting = new Promise<void>((resolve) => (finish = resolve));
      porta.next(async (agent) => {
        await waiting;
        await agent.say("One.");
      });
      ({ run, recorder } = start());
      await recorder.until(() => recorder.of("accepted")[0]);
      conversation = conversationOf(recorder);
      finish();
      await vi.waitFor(() => {
        // It looks idle before the agent has started, too.
        expect(conversation.steps.at(-1)).toMatchObject({
          type: STEP.response,
          status: STATUS.done,
        });
        expect(conversation.status).toBe("CASCADE_RUN_STATUS_IDLE");
      });
      expect(recorder.draft()).toBe("");
    };

    it("leaves the work for them alone", async () => {
      await finishUnseen();
      await goOn("Working for somebody else");

      await run.cancel();
      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "One.",
      });
      isUndisturbed();
    });

    it("leaves it alone when it took the place of this one", async () => {
      porta.next(hang("Working"));
      ({ run, recorder } = start());
      await writing(recorder, "Working");
      conversation = conversationOf(recorder);
      porta.server.undo(conversation.id, 0);
      await goOn("Working for somebody else");

      await run.cancel();
      expect(await recorder.result()).toMatchObject({
        status: "canceled",
        text: "Working",
        notice: expect.stringContaining("no longer in the conversation"),
      });
      isUndisturbed();
    });

    it("ends without a word when another one took its place", async () => {
      porta.next(hang("Working"));
      ({ run, recorder } = start());
      await writing(recorder, "Working");
      conversation = conversationOf(recorder);
      porta.server.undo(conversation.id, 0);
      await goOn("Working for somebody else");
      expect(conversation.status).toBe("CASCADE_RUN_STATUS_RUNNING");

      expect(await recorder.result()).toMatchObject({
        status: "canceled",
        text: "Working",
        notice: expect.stringContaining("no longer in the conversation"),
      });
      isUndisturbed();
    });

    it("leaves it alone before its message has shown up", async () => {
      await finishUnseen();
      // All that can be seen of the other one is that the agent is at work.
      conversation.status = "CASCADE_RUN_STATUS_RUNNING";
      await run.cancel();
      expect(porta.server.bodiesOf("CancelCascadeInvocation")).toEqual([]);
      conversation.status = "CASCADE_RUN_STATUS_IDLE";
      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "One.",
      });
    });
  });

  it.each([
    ["allowed", STATUS.running],
    ["denied", STATUS.canceled],
  ])(
    "reaches an agent that goes on after the human %s something",
    async (_answer, status) => {
      porta.next(async (agent) => {
        const { conversation } = agent;
        const { update } = await agent.ask({
          type: STEP.command,
          metadata: agent.call("run_command"),
          runCommand: { proposedCommandLine: "rm -r build" },
        });
        // For a moment, it looks idle, and does not hear that it has to stop.
        update({ status });
        conversation.status = "CASCADE_RUN_STATUS_IDLE";
        porta.server.intercept = (method) =>
          method === "CancelCascadeInvocation" ? {} : undefined;
        const requests = porta.server.bodiesOf.bind(porta.server);
        await vi.waitFor(
          () => expect(requests("CancelCascadeInvocation")).not.toEqual([]),
          { interval: 5 },
        );
        porta.server.intercept = undefined;
        conversation.status = "CASCADE_RUN_STATUS_RUNNING";
        await agent.pause(2_000);
        await agent.say("Went on.");
      });
      const { run, recorder } = start();
      const { id } = await recorder.approval();
      await run.respond(id, { optionId: "allow" });
      await run.cancel();
      expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
      expect(conversationOf(recorder).status).toBe("CASCADE_RUN_STATUS_IDLE");
    },
  );

  it("reaches an agent that has not started yet", async () => {
    porta.next(hang("Working"));
    const { run, recorder } = start();
    await recorder.until(() => recorder.of("accepted")[0]);
    await run.cancel();
    expect(await recorder.result()).toMatchObject({ status: "canceled" });
    await sleep(100);
    expect(conversationOf(recorder).status).toBe("CASCADE_RUN_STATUS_IDLE");
  });
});

describe("a Language Server that goes away", () => {
  beforeEach(async () => {
    await porta.dispose();
    porta = await AntigravityHarness.create({ timing: { lostMs: 400 } });
  });

  it("ends the run with what there is once it is back", async () => {
    porta.next(hang("Half an ans"));
    const { recorder } = start();
    await writing(recorder, "Half an ans");
    await porta.server.stop();
    await sleep(100);
    await porta.server.start();

    expect(await recorder.result()).toMatchObject({
      status: "interrupted",
      text: "Half an ans",
      error: { code: "unfinished" },
    });
  });

  it("leaves nothing that looks as if it still went on", async () => {
    porta.next(async (agent) => {
      agent.add({
        type: STEP.command,
        status: STATUS.running,
        runCommand: { commandLine: "make" },
      });
      await agent.pause(60_000);
    });
    const { recorder } = start();
    await recorder.until(() => recorder.of("activity")[0]);
    await porta.server.stop();
    expect((await recorder.result()).status).toBe("interrupted");
    expect(recorder.of("activity").at(-1)?.item).toMatchObject({
      command: "make",
      status: "interrupted",
    });
  });

  it.each([
    ["no other one", false],
    ["another one, which does not know the conversation", true],
  ])("leaves open how the turn ended (%s)", async (_case, hasOther) => {
    if (hasOther) await porta.addServer("/work/app");
    porta.next(hang("Half an ans"));
    const { recorder } = start();
    await writing(recorder, "Half an ans");
    await porta.server.stop();
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "Half an ans",
      error: {
        code: "connection_lost",
        message:
          "Porta lost the connection to Antigravity while it was working. Check what it did before you try again.",
      },
    });
  });

  it("does not matter when it is only unreachable for a moment", async () => {
    porta.next(async (agent) => {
      await agent.pause(200);
      await agent.say("Still here.");
    });
    const { recorder } = start();
    await recorder.until(() => recorder.of("accepted")[0]);
    porta.server.intercept = () => {
      throw new Disconnect();
    };
    await sleep(150);
    porta.server.intercept = undefined;
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Still here.",
    });
  });

  it.each(["the same", "a new"])(
    "is found under its new address for %s conversation",
    async (which) => {
      const { nativeSessionId } = await play(reply("One."));
      await porta.server.stop();
      await porta.server.start();
      const { result } = await play(reply("Two."), {
        nativeSessionId: which === "a new" ? undefined : nativeSessionId,
      });
      expect(result.text).toBe("Two.");
    },
  );

  it("while it takes a message leaves the conversation to tell", async () => {
    porta.next(reply("I got it."));
    porta.server.intercept = (method, { cascadeId, items }) => {
      if (method !== "SendUserCascadeMessage") return undefined;
      porta.server.write(cascadeId, items[0].text);
      throw new Disconnect();
    };
    const { recorder } = start();
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "I got it.",
    });
    expect(porta.prompts()).toHaveLength(1);
  });

  it("does not count as a failed run when nobody knows whether it got the message", async () => {
    porta.server.intercept = (method) => {
      if (method === "SendUserCascadeMessage") throw new Disconnect();
      return undefined;
    };
    const { recorder } = start();
    // The hub sends the message of a failed run again with the next one.
    expect(await recorder.result()).toMatchObject({
      status: "interrupted",
      text: "",
      error: {
        code: "unfinished",
        message: expect.stringContaining("cannot tell"),
      },
    });
    expect(porta.server.bodiesOf("SendUserCascadeMessage")).toHaveLength(1);
  });

  it("does not take what somebody writes then for the lost message", async () => {
    porta.server.intercept = (method, { cascadeId }) => {
      if (method !== "SendUserCascadeMessage") return undefined;
      porta.server.write(cascadeId, "How is the weather?");
      throw new Disconnect();
    };
    porta.next(reply("It is sunny."));
    const { recorder } = start();
    expect(await recorder.result()).toMatchObject({
      status: "interrupted",
      text: "",
      error: { message: expect.stringContaining("cannot tell") },
    });
    expect(recorder.of("accepted")).toEqual([]);
  });

  it("reports a message that it refused", async () => {
    porta.server.intercept = (method) => {
      if (method !== "SendUserCascadeMessage") return undefined;
      throw new Refusal(500, "unknown", "out of quota");
    };
    const { recorder } = start();
    expect(await recorder.result()).toEqual({
      status: "failed",
      text: "",
      error: {
        code: "agent_error",
        message: "Antigravity reported an error: out of quota",
      },
    });
  });
});

describe("after a restart of Porta", () => {
  it("follows a run that is still going", async () => {
    let goOn = () => {};
    const waiting = new Promise<void>((resolve) => (goOn = resolve));
    porta.next(async (agent) => {
      const update = agent.add({
        type: STEP.response,
        status: STATUS.generating,
        plannerResponse: { modifiedResponse: "First half, " },
      });
      await waiting;
      update({ ...answer("First half, second half."), metadata: undefined });
    });
    const first = start();
    await writing(first.recorder, "First half, ");
    await porta.restart();
    expect(await first.recorder.result()).toMatchObject({
      status: "interrupted",
      error: { code: "server_stopped" },
    });

    const { recorder } = recover(idsOf(first.recorder));
    await writing(recorder, "First half, ");
    goOn();
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "First half, second half.",
    });
    expect(recorder.of("session")[0].cwd).toBe(porta.cwd);
    expect(porta.prompts()).toHaveLength(1);
  });

  it("waits for an agent that has not started yet", async () => {
    porta.next(async (agent) => {
      agent.conversation.status = "CASCADE_RUN_STATUS_IDLE";
      await agent.pause(300);
      agent.conversation.status = "CASCADE_RUN_STATUS_RUNNING";
      await agent.say("Done.");
    });
    const { recorder: lost } = start();
    await lost.until(() => lost.of("accepted")[0]);
    await porta.restart();
    const { recorder } = recover(idsOf(lost));
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Done.",
    });
  });

  it("shows an open request again under the same ID", async () => {
    porta.next(askCommand);
    const first = start();
    const { id } = await first.recorder.approval();
    await porta.restart();

    const { run, recorder } = recover(idsOf(first.recorder));
    expect((await recorder.approval()).id).toBe(id);
    await run.respond(id, { optionId: "allow" });
    expect((await recorder.result()).text).toBe("Built it.");
  });

  it("finds an answer that is not the last one any more", async () => {
    const first = await play(reply("One."));
    await play(reply("Two."), first);
    porta.next(hang("Three"));
    porta.server.write(first.nativeSessionId, "And three?");
    await porta.restart();

    const { recorder } = recover(first);
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "One.",
    });
    expect(recorder.draft()).toBe("One.");
  });

  it("tells at once that a run was stopped in the meantime", async () => {
    porta.next(hang("Half an ans"));
    const first = start();
    await writing(first.recorder, "Half an ans");
    await porta.restart();
    porta.server.cancel(conversationOf(first.recorder).id);
    await sleep(20);

    const { recorder } = recover(idsOf(first.recorder));
    expect(await recorder.result()).toEqual({
      status: "canceled",
      text: "Half an ans",
      notice: "It was stopped in Antigravity.",
    });
  });

  it("does not take another message in its place for the one it looks for", async () => {
    const first = await play(reply("One."));
    porta.server.undo(first.nativeSessionId, 0);
    await sleep(5);
    await play(reply("Other."), {
      nativeSessionId: first.nativeSessionId,
      prompt: "Something else",
    });
    const { recorder } = recover(first);
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "",
    });
  });

  it("can stop a run that it only looks up", async () => {
    porta.next(hang("Working"));
    const first = start();
    await writing(first.recorder, "Working");
    await porta.restart();
    const { run, recorder } = recover(idsOf(first.recorder));
    await writing(recorder, "Working");
    await run.cancel();
    expect(await recorder.result()).toEqual({
      status: "canceled",
      text: "Working",
    });
  });

  it("can stop a run before it has looked it up", async () => {
    porta.next(hang("Working"));
    const first = start();
    await writing(first.recorder, "Working");
    await porta.restart();
    const { run, recorder } = recover(idsOf(first.recorder));
    await run.cancel();
    expect(await recorder.result()).toEqual({
      status: "canceled",
      text: "Working",
    });
    expect(porta.server.bodiesOf("CancelCascadeInvocation")).not.toEqual([]);
  });

  it.each(["follow", "stop"])(
    "says that it could not %s it when Antigravity is not running",
    async (what) => {
      const first = await play(reply("One."));
      await porta.server.stop();
      const { run, recorder } = recover(first);
      if (what === "stop") await run.cancel();
      // The hub does not count this as a failure of the agent.
      expect((await recorder.result()).error?.code).toBe("agent_unavailable");
    },
  );
});

describe("listing conversations", () => {
  const at = (hour: number) => `2026-06-01T0${hour}:00:00Z`;
  const add = (
    conversation: Partial<FakeConversation>,
    server = porta.server,
  ) =>
    server.addConversation({
      steps: [user("Hello")],
      lastModifiedTime: at(1),
      ...conversation,
    });
  const titles = async (query: { project?: string; text?: string } = {}) =>
    (await porta.adapter.listSessions({ limit: 20, ...query })).sessions.map(
      ({ title }) => title,
    );

  it("puts the newest first and leaves out empty ones", async () => {
    add({ title: "Old", lastModifiedTime: at(1) });
    add({ title: "New", lastModifiedTime: at(3) });
    add({ lastModifiedTime: at(2) });
    add({ steps: [], lastModifiedTime: at(4) });
    expect(await titles()).toEqual(["New", "Untitled conversation", "Old"]);
  });

  it("includes those that were not opened since Antigravity started", async () => {
    add({ title: "Opened" });
    const steps = [user("Hello")];
    porta.putOnDisk({ title: "On disk", steps, lastModifiedTime: at(2) });
    expect(await titles({ text: "disk" })).toEqual(["On disk"]);
    expect(await titles()).toEqual(["On disk", "Opened"]);
  });

  it("tries only now and then to load one that nobody can load", async () => {
    const { id } = porta.putOnDisk({ title: "Damaged" });
    porta.server.conversations.delete(id);
    add({ title: "Opened" });
    expect(await titles()).toEqual(["Opened"]);
    expect(await titles()).toEqual(["Opened"]);
    const attempts = () =>
      porta.server.bodiesOf("GetCascadeTrajectorySteps").length;
    expect(attempts()).toBe(1);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    expect(await titles()).toEqual(["Opened"]);
    expect(attempts()).toBe(2);
  });

  describe("that are too old or too slow to load", () => {
    const search = (text: string) =>
      porta.adapter.listSessions({ limit: 20, text });
    const putOnDisk = (title: string, day = 1) =>
      porta.putOnDisk({
        title,
        steps: [user("Hello")],
        lastModifiedTime: new Date(Date.UTC(2026, 0, day)).toISOString(),
      });

    it("says that it did not search the oldest ones", async () => {
      for (let day = 2; day <= 101; day++) putOnDisk(`Day ${day}.`, day);
      expect(await search("day 2.")).toMatchObject({
        sessions: [{ title: "Day 2." }],
        truncated: false,
      });
      putOnDisk("Day 1.", 1);
      expect(await search("day 1.")).toEqual({ sessions: [], truncated: true });
      // Who reads a plain list would search for it, also in vain.
      const all = await porta.adapter.listSessions({ limit: 200 });
      expect([all.sessions.length, all.truncated]).toEqual([100, false]);
    });

    it("says so of one that is still being loaded", async () => {
      putOnDisk("Slow");
      let goOn = () => {};
      const waiting = new Promise<void>((resolve) => (goOn = resolve));
      porta.server.intercept = async (method) => {
        if (method === "GetCascadeTrajectorySteps") await waiting;
        return undefined;
      };
      const first = search("slow");
      await vi.waitFor(() =>
        expect(porta.server.bodiesOf("GetCascadeTrajectorySteps")).toHaveLength(
          1,
        ),
      );
      expect(await search("slow")).toEqual({ sessions: [], truncated: true });
      goOn();
      const found = { sessions: [{ title: "Slow" }], truncated: false };
      expect(await first).toMatchObject(found);
      expect(await search("slow")).toMatchObject(found);
    });

    it("says nothing of one that nobody can load", async () => {
      porta.server.conversations.delete(putOnDisk("Damaged").id);
      expect(await search("damaged")).toEqual({
        sessions: [],
        truncated: false,
      });
    });
  });

  it("takes the longest version when two windows know a conversation", async () => {
    const other = await porta.addServer("/work/app");
    const id = randomUUID();
    const steps = [user("Hello"), answer("Hi")];
    const workspaceUri = "file:///work/app";
    add({ id, title: "Short", workspaceUri });
    add({ id, title: "Long", workspaceUri, steps }, other);
    expect(await titles()).toEqual(["Long"]);
  });

  it("leaves out projects that are not open, because they cannot go on", async () => {
    porta.servers.length = 0;
    await porta.server.stop();
    const app = await porta.addServer("/work/app");
    await porta.addServer("/work/site");
    add({ title: "App" }, app);
    add({ title: "Site", workspaceUri: "file:///work/site" }, app);
    add({ title: "Closed", workspaceUri: "file:///work/closed" }, app);
    expect((await titles()).sort()).toEqual(["App", "Site"]);
  });

  it("filters by folder, project name and title", async () => {
    add({ title: "Tidal scheduler", workspaceUri: "file:///e%3A/Work/Porta" });
    add({ title: "Something else", workspaceUri: "file:///home/me/porta" });
    add({ title: "No project", workspaceUri: undefined });
    expect(await titles({ project: "e:/work/porta/" })).toEqual([
      "Tidal scheduler",
    ]);
    expect(await titles({ project: "PORTA" })).toHaveLength(2);
    expect(await titles({ project: "/home/me" })).toEqual([]);
    expect(await titles({ text: " tidal " })).toEqual(["Tidal scheduler"]);
    expect(await titles({ text: "ort" })).toHaveLength(2);
  });

  it("does without a window that does not answer", async () => {
    add({ title: "Here" });
    const other = await porta.addServer("/work/app");
    other.intercept = () => {
      throw new Disconnect();
    };
    expect(await titles()).toEqual(["Here"]);

    porta.server.intercept = other.intercept;
    discovery.invalidate();
    await expect(titles()).rejects.toMatchObject({
      code: "agent_unavailable",
      message: expect.stringContaining("does not answer"),
    });
  });

  it("says which conversations are busy", async () => {
    add({ title: "Busy", status: "CASCADE_RUN_STATUS_RUNNING" });
    const { sessions } = await porta.adapter.listSessions({ limit: 1 });
    expect(sessions[0].activity).toBe("running");
  });
});

describe("reading a conversation", () => {
  const time = (second: number) =>
    new Date(Date.UTC(2026, 5, 1, 0, 0, second)).toISOString();
  const read = (id: string, limit = 20) =>
    porta.adapter.readSession(id, { limit });

  it("reads only as much of a long one as it needs", async () => {
    const steps = Array.from({ length: 400 }, (_, turn) => [
      user(`Question ${turn}`, time(turn)),
      answer(`Answer ${turn}`),
    ]).flat();
    const { id } = porta.server.addConversation({ steps });
    const history = await read(id, 3);
    expect(history?.turns).toMatchObject([
      { prompt: "Question 397", answer: "Answer 397", startedAt: time(397) },
      { prompt: "Question 398", answer: "Answer 398", status: "completed" },
      { prompt: "Question 399", answer: "Answer 399", status: "completed" },
    ]);
    expect(history?.truncated).toBe(true);
    const offsets = porta.server
      .bodiesOf("GetCascadeTrajectorySteps")
      .map(({ stepOffset }) => stepOffset);
    expect(offsets).toEqual([700]);

    const all = await read(id, 1_000);
    expect(all?.turns).toHaveLength(400);
    expect(all?.truncated).toBe(false);
    expect(all?.turns.at(-1)?.id).toBe(history?.turns.at(-1)?.id);
  });

  it("reads back to the original input when a page starts with live corrections", async () => {
    const { id } = porta.server.addConversation({
      steps: [user("Original", time(1)), answer("Old.")],
    });
    const nativeTurnId = (await read(id))!.turns[0].id;
    const steps = porta.server.conversations.get(id)!.steps;
    const steerKeys = ["First", "Second"].map((prompt) => {
      steps.push({ ...user(prompt), metadata: { isInterruptingStep: true } });
      return keyOfUpdate({ nativeTurnId, prompt, promptId: randomUUID() });
    });
    steps.push(...Array.from({ length: 97 }, () => ({})), answer("Final."));
    const history = await porta.adapter.readSession(id, {
      limit: 1,
      steerKeys,
    });
    expect(history?.turns).toMatchObject([
      { id: nativeTurnId, prompt: "Original", answer: "Final." },
    ]);
    expect(history?.truncated).toBe(false);
  });

  it("goes back until it finds the beginning of a long turn", async () => {
    const work = Array.from({ length: 450 }, () => ({
      ...answer(""),
      plannerResponse: { toolCalls: [{ name: "view_file" }] },
    }));
    const { id } = porta.server.addConversation({
      steps: [
        user("Earlier"),
        answer("Yes."),
        user("Go"),
        ...work,
        answer("Done."),
      ],
    });
    const history = await read(id, 1);
    expect(history?.turns).toMatchObject([{ prompt: "Go", answer: "Done." }]);
    expect(history?.truncated).toBe(true);
  });

  it("skips a step that is too large to send", async () => {
    const { id, steps } = porta.server.addConversation({
      steps: [
        user("One", time(1)),
        answer("First."),
        answer("huge"),
        user("Two", time(2)),
        answer("Second."),
      ],
    });
    porta.server.intercept = (method, { stepOffset }) => {
      if (method !== "GetCascadeTrajectorySteps" || stepOffset > 2)
        return undefined;
      if (stepOffset === 2)
        throw new Refusal(
          500,
          "internal",
          "step at offset 2 larger than 4194304 byte limit",
        );
      return { steps: steps.slice(stepOffset, 2) };
    };
    expect((await read(id))?.turns).toMatchObject([
      { prompt: "One", answer: "First." },
      { prompt: "Two", answer: "Second." },
    ]);
  });

  it("does not take the answer to a picture that is too large for another one", async () => {
    const { id } = porta.server.addConversation({
      steps: [
        user("One", time(1)),
        answer("First."),
        {
          ...user("What is this?", time(2)),
          userInput: {
            items: [{ text: "What is this?" }],
            media: [
              { mimeType: "image/png", inlineData: "x".repeat(5_000_000) },
            ],
          },
        },
        answer("A shopping list."),
      ],
    });
    expect((await read(id))?.turns).toMatchObject([
      { prompt: "One", answer: "First." },
      { answer: "A shopping list." },
    ]);
  });

  it("tells messages apart that have no time", async () => {
    const { id } = porta.server.addConversation({
      steps: [user("One"), answer("First."), user("One"), answer("Second.")],
    });
    expect((await read(id))?.turns).toMatchObject([
      { id: expect.stringMatching(/^0-\w+$/), answer: "First." },
      { id: expect.stringMatching(/^2-\w+$/), answer: "Second." },
    ]);
  });

  it("ends when somebody takes messages back in the meantime", async () => {
    const { nativeSessionId } = await play(reply("One."));
    await play(reply("Two."), { nativeSessionId });
    porta.server.intercept = (method) => {
      if (method === "GetCascadeTrajectorySteps")
        porta.server.undo(nativeSessionId, 2);
      return undefined;
    };
    expect((await read(nativeSessionId))?.turns).toMatchObject([
      { answer: "One." },
    ]);
  });

  it("notices text that was written in place, and a new title", async () => {
    const conversation = porta.server.addConversation({
      steps: [user("One", time(1)), answer("Half")],
    });
    const { id, steps } = conversation;
    const { revision: unlessRevision } = (await read(id))!;
    const options = { limit: 5, unlessRevision };
    expect(await porta.adapter.readSession(id, options)).toBeNull();
    steps[1] = answer("Half and half");
    const history = await porta.adapter.readSession(id, options);
    expect(history?.turns[0].answer).toBe("Half and half");
    steps[1] = answer("Half");
    conversation.title = "Halves";
    expect(await porta.adapter.readSession(id, options)).not.toBeNull();
  });

  it("finds a conversation that is only on disk", async () => {
    const { id } = porta.server.addConversation({
      title: "From last week",
      steps: [user("One", time(1)), answer("First.")],
      isUnloaded: true,
    });
    expect(await read(id)).toMatchObject({
      session: { title: "From last week", activity: "idle" },
      turns: [{ answer: "First." }],
    });
  });

  it("tells how each turn went", async () => {
    const cut = { ...answer("Half"), status: STATUS.canceled };
    const { id } = porta.server.addConversation({
      status: "CASCADE_RUN_STATUS_RUNNING",
      steps: [
        user("a"),
        answer("Yes."),
        user("b"),
        cut,
        user("c"),
        { type: STEP.error, errorMessage: { error: { shortError: "no" } } },
        user("d"),
        { type: "CORTEX_STEP_TYPE_FIND", status: STATUS.failed },
        user("e"),
        user("f"),
        answer("Working"),
      ],
    });
    const history = await read(id);
    expect(
      history?.turns.map(({ status, answer }) => [status, answer]),
    ).toEqual([
      ["completed", "Yes."],
      ["interrupted", "Half"],
      ["failed", ""],
      ["interrupted", ""],
      ["interrupted", ""],
      ["running", "Working"],
    ]);
    expect(history?.session.activity).toBe("running");
  });
});
