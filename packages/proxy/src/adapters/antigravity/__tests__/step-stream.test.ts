import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messageTracker } from "../../../message-tracker.js";
import { RPCError } from "../../../rpc.js";
import { conversationSignals } from "../../../signals.js";
import type { StepListener, StepStream } from "../step-stream.js";

const { rpcForConversation, getStepCount } = vi.hoisted(() => ({
  rpcForConversation: vi.fn(),
  getStepCount: vi.fn(),
}));

vi.mock("../../../routing.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  rpcForConversation,
  getStepCount,
}));

const {
  buildRecoverableStepDelta,
  followSteps,
  getActivePollFetchOffset,
  shouldActivateIdlePolling,
} = await import("../step-stream.js");

const IDLE = "CASCADE_RUN_STATUS_IDLE";
const RUNNING = "CASCADE_RUN_STATUS_RUNNING";

/** The conversation as the Language Server has it. */
let conversation: { status: string; steps: unknown[] };
/** Why the Language Server cannot send the steps from an offset on. */
let failure: (offset: number) => Error | undefined;
/** How long it takes to answer when somebody asks for steps now. */
let delay: number;
let streams: StepStream[];

function texts(count: number, from = 0): string[] {
  return Array.from({ length: count }, (_, index) => `step ${from + index}`);
}

function follow(targetApp?: string, more: Partial<StepListener> = {}) {
  const events: unknown[] = [];
  const stream = followSteps(
    "c-1",
    {
      onReady: (stepCount) => events.push(["ready", stepCount]),
      onSteps: (offset, steps) => events.push(["steps", offset, steps]),
      onStatus: (running) => events.push(["running", running]),
      ...more,
    },
    { label: "ws:c-1", targetApp },
  );
  streams.push(stream);
  return {
    stream,
    /** What was reported since the last call. */
    reported: () => events.splice(0),
  };
}

const oversized = (offset: number) =>
  new RPCError(
    `step at offset ${offset} larger than 4194304 byte limit`,
    "internal",
  );

const invalid = () =>
  new RPCError("string field contains invalid UTF-8", "internal");

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const activate = (cascadeId = "c-1") =>
  conversationSignals.emit("activate", cascadeId);
const callCount = (method: string) =>
  rpcForConversation.mock.calls.filter(([name]) => name === method).length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
  conversation = { status: IDLE, steps: [] };
  failure = () => undefined;
  delay = 0;
  streams = [];
  rpcForConversation
    .mockReset()
    .mockImplementation(
      async (
        method: string,
        _id: string,
        { stepOffset }: { stepOffset: number },
      ) => {
        // Empty fields are left out.
        if (method === "GetCascadeTrajectory") {
          return {
            status: conversation.status,
            numTotalSteps: conversation.steps.length || undefined,
          };
        }
        if (delay > 0) await new Promise((done) => setTimeout(done, delay));
        const error = failure(stepOffset);
        if (error) throw error;
        const steps = conversation.steps.slice(stepOffset);
        return steps.length > 0 ? { steps } : {};
      },
    );
  getStepCount.mockReset().mockImplementation(async () => ({
    count: conversation.steps.length,
    instance: undefined,
  }));
});

afterEach(() => {
  for (const stream of streams) stream.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("an idle conversation", () => {
  it.each([0, 2])(
    "reports its %i steps and looks for changes once a second",
    async (count) => {
      conversation.steps = texts(count);
      const { reported } = follow();
      await pass(999);

      expect(reported()).toEqual([
        ["ready", count],
        ["running", false],
      ]);
      expect(callCount("GetCascadeTrajectory")).toBe(1);

      await pass(1);
      expect(callCount("GetCascadeTrajectory")).toBe(2);
      await pass(5000);
      expect(callCount("GetCascadeTrajectory")).toBe(7);
      expect(callCount("GetCascadeTrajectorySteps")).toBe(0);
      expect(reported()).toEqual([]);
    },
  );

  it("follows steps that somebody else added until they stop coming", async () => {
    conversation.steps = texts(2);
    const { reported } = follow();
    await pass(500);
    reported();

    conversation.steps = texts(3);
    await pass(501);
    expect(reported()).toEqual([
      ["running", true],
      ["steps", 0, texts(3)],
    ]);

    // Three polls without a new step, then the status decides.
    await pass(599);
    expect(reported()).not.toContainEqual(["running", false]);
    await pass(1);
    expect(reported()).toContainEqual(["running", false]);

    const polls = callCount("GetCascadeTrajectorySteps");
    await pass(3000);
    expect(callCount("GetCascadeTrajectorySteps")).toBe(polls);
  });

  it("starts empty when the Language Server is not there, and picks up later", async () => {
    conversation.steps = texts(1);
    rpcForConversation.mockRejectedValueOnce(
      new RPCError("gone", "unavailable"),
    );
    rpcForConversation.mockRejectedValueOnce(
      new RPCError("gone", "unavailable"),
    );
    const { reported } = follow();
    await pass(1000);

    expect(reported()).toEqual([["ready", 0]]);
    expect(console.log).not.toHaveBeenCalled();

    await pass(1001);
    expect(reported()).toEqual([
      ["running", true],
      ["steps", 0, texts(1)],
    ]);
  });

  it("says that nobody works on it as soon as it knows, and only once", async () => {
    conversation.steps = texts(3);
    rpcForConversation.mockRejectedValueOnce(
      new RPCError("gone", "unavailable"),
    );
    const { stream, reported } = follow();
    await pass(0);
    stream.sync(3);
    expect(reported()).toEqual([["ready", 0]]);

    await pass(1000);
    expect(reported()).toEqual([
      ["steps", 0, texts(3)],
      ["running", false],
    ]);
    await pass(5000);
    expect(reported()).toEqual([]);
  });
});

describe("a running conversation", () => {
  it("is polled five times a second, each time with the last 20 steps", async () => {
    conversation = { status: RUNNING, steps: texts(50) };
    const { reported } = follow();
    await pass(0);

    expect(reported()).toEqual([
      ["ready", 50],
      ["running", true],
      ["steps", 30, texts(20, 30)],
    ]);

    conversation.steps = texts(53);
    await pass(199);
    expect(reported()).toEqual([]);
    await pass(1);
    expect(reported()).toEqual([["steps", 30, texts(23, 30)]]);
    await pass(200);
    expect(reported()).toEqual([["steps", 33, texts(20, 33)]]);
  });

  it.each([7, 10])(
    "is read to the end when only %i steps fit into one response",
    async (fitting) => {
      const answer = rpcForConversation.getMockImplementation()!;
      rpcForConversation.mockImplementation(async (...args) => {
        const { steps, ...rest } = await answer(...args);
        return steps ? { steps: steps.slice(0, fitting) } : rest;
      });
      conversation = { status: RUNNING, steps: texts(50) };
      const shown: unknown[] = texts(30);
      const { reported } = follow(undefined, {
        onSteps: (offset, steps) => {
          expect(offset).toBeLessThanOrEqual(shown.length);
          shown.splice(offset, Infinity, ...steps);
        },
      });
      await pass(0);
      expect(shown).toEqual(texts(50));

      // The text of the last step is written in place.
      conversation.steps = [...texts(49), "step 49, longer"];
      await pass(200);
      expect(shown).toEqual(conversation.steps);

      conversation.steps = texts(53);
      await pass(800);
      expect(shown).toEqual(texts(53));

      conversation = { status: IDLE, steps: texts(75) };
      await pass(6000);
      expect(shown).toEqual(texts(75));
      expect(reported().at(-1)).toEqual(["running", false]);
    },
  );

  it("shows with new steps whether others took the place of the known ones", async () => {
    conversation = { status: RUNNING, steps: texts(30) };
    const { reported } = follow();
    await pass(300);
    reported();

    // Somebody takes everything back and goes on between two requests.
    const others = Array.from({ length: 40 }, (_, index) => `other ${index}`);
    const answer = rpcForConversation.getMockImplementation()!;
    rpcForConversation.mockImplementation(async (method: string, ...rest) => {
      if (method === "GetCascadeTrajectory") conversation.steps = others;
      return answer(method, ...rest);
    });
    await pass(100);
    expect(reported()).toEqual([
      ["steps", 10, texts(20, 10)],
      ["steps", 10, others.slice(10)],
    ]);
  });

  it("reports text that is written in place, without taking it for a new step", async () => {
    conversation = { status: RUNNING, steps: ["Hel"] };
    const { reported } = follow();
    await pass(0);
    reported();

    conversation.steps = ["Hello"];
    await pass(200);
    expect(reported()).toEqual([["steps", 0, ["Hello"]]]);

    conversation.steps = ["Hello!"];
    conversation.status = IDLE;
    await pass(5200);
    expect(reported().at(-1)).toEqual(["running", false]);
  });

  it.each([IDLE, "CASCADE_RUN_STATUS_ERROR", "CASCADE_RUN_STATUS_UNLOADED"])(
    "goes on until the status is %s",
    async (status) => {
      conversation = { status: RUNNING, steps: texts(1) };
      const { reported } = follow();
      await pass(20_000);
      expect(reported()).not.toContainEqual(["running", false]);

      conversation.status = status;
      await pass(600);
      expect(reported().at(-1)).toEqual(["running", false]);

      conversation.status = RUNNING;
      await pass(1000);
      expect(reported()).toContainEqual(["running", true]);
    },
  );

  it("shows the last words of the agent, however late they come", async () => {
    conversation = { status: RUNNING, steps: ["Hel"] };
    const { reported } = follow();
    await pass(6000);
    reported();

    // It finishes after a look at the steps, right before one at the status.
    const answer = rpcForConversation.getMockImplementation()!;
    rpcForConversation.mockImplementation(async (method: string, ...rest) => {
      if (method === "GetCascadeTrajectory") {
        conversation = { status: IDLE, steps: ["Hello"] };
      }
      return answer(method, ...rest);
    });
    await pass(600);
    expect(reported().slice(-2)).toEqual([
      ["steps", 0, ["Hello"]],
      ["running", false],
    ]);
  });

  it.each([
    ["a new step", () => undefined],
    [
      "a new step that cannot be read",
      (offset: number) =>
        offset < conversation.steps.length ? oversized(offset) : undefined,
    ],
  ])(
    "asks for the status after three polls in a row without %s",
    async (_name, read) => {
      conversation.status = RUNNING;
      failure = read;
      follow();
      await pass(6000);

      const before = callCount("GetCascadeTrajectory");
      const statusRequests = () => callCount("GetCascadeTrajectory") - before;
      for (let round = 0; round < 5; round++) {
        conversation.steps.push("new");
        await pass(400);
      }
      expect(statusRequests()).toBe(0);

      await pass(400);
      expect(statusRequests()).toBe(1);
      await pass(400);
      expect(statusRequests()).toBe(1);
      await pass(200);
      expect(statusRequests()).toBe(2);
    },
  );

  it("goes on while the Language Server does not answer", async () => {
    conversation = { status: RUNNING, steps: texts(1) };
    const { reported } = follow();
    await pass(6000);
    reported();

    conversation.steps = texts(2);
    const answer = rpcForConversation.getMockImplementation()!;
    rpcForConversation.mockRejectedValue(new RPCError("gone", "unavailable"));
    await pass(6000);
    expect(reported()).toEqual([]);

    rpcForConversation.mockImplementation(answer);
    await pass(200);
    expect(reported()).toEqual([["steps", 0, texts(2)]]);
  });
});

describe("activation", () => {
  it("polls at once, and gives the agent five seconds to start", async () => {
    const { reported } = follow();
    await pass(300);
    reported();

    activate();
    expect(reported()).toEqual([["running", true]]);
    expect(vi.getTimerCount()).toBe(1);
    await pass(0);
    expect(callCount("GetCascadeTrajectorySteps")).toBe(1);

    await pass(5199);
    expect(reported()).toEqual([]);
    await pass(1);
    expect(reported()).toEqual([["running", false]]);
  });

  it("starts the five seconds again with every activation", async () => {
    const { reported } = follow();
    await pass(0);
    activate();
    await pass(3000);
    activate();
    await pass(5000);

    expect(reported()).toEqual([
      ["ready", 0],
      ["running", false],
      ["running", true],
    ]);
    await pass(600);
    expect(reported()).toEqual([["running", false]]);
  });

  it("counts as well when it comes before the first answer", async () => {
    conversation.steps = texts(1);
    const { reported } = follow();
    activate();
    await pass(0);
    expect(reported()).toEqual([
      ["running", true],
      ["ready", 1],
      ["steps", 0, texts(1)],
    ]);

    conversation.steps = texts(2);
    await pass(200);
    expect(reported()).toEqual([["steps", 0, texts(2)]]);
    await pass(4700);
    expect(reported()).not.toContainEqual(["running", false]);
    await pass(700);
    expect(reported().at(-1)).toEqual(["running", false]);
  });

  it("ignores other conversations", async () => {
    const { reported } = follow();
    await pass(0);
    activate("c-2");
    await pass(900);

    expect(reported()).toEqual([
      ["ready", 0],
      ["running", false],
    ]);
  });
});

describe("steps that the Language Server cannot send", () => {
  const placeholder = (text: string) =>
    expect.objectContaining({
      _corrupted: true,
      userInput: { items: [{ text: expect.stringContaining(text) }] },
    });

  beforeEach(() => {
    conversation = { status: RUNNING, steps: texts(5) };
  });

  it("puts a placeholder where a new step is too large, and goes on after it", async () => {
    const { reported } = follow();
    await pass(0);
    reported();

    conversation.steps = texts(7);
    failure = (offset) => (offset <= 5 ? oversized(5) : undefined);
    await pass(200);
    expect(reported()).toEqual([["steps", 5, [placeholder("4MB")]]]);

    // The overlap never reaches back over the bad step.
    await pass(400);
    expect(reported()).toEqual([
      ["steps", 6, texts(1, 6)],
      ["steps", 6, texts(1, 6)],
    ]);
  });

  it("does the same for the first step of all", async () => {
    conversation.steps = [];
    const { reported } = follow();
    await pass(0);
    reported();

    conversation.steps = texts(2);
    failure = (offset) => (offset === 0 ? oversized(0) : undefined);
    await pass(400);
    expect(reported()).toEqual([
      ["steps", 0, [placeholder("4MB")]],
      ["steps", 1, texts(1, 1)],
    ]);
  });

  it("does not replace steps that the client already has", async () => {
    failure = (offset) => (offset <= 2 ? oversized(2) : undefined);
    const { reported } = follow();
    await pass(200);

    expect(reported()).toEqual([
      ["ready", 5],
      ["running", true],
      ["steps", 3, texts(2, 3)],
    ]);
  });

  it("searches for the next step that works after invalid text", async () => {
    const { reported } = follow();
    await pass(0);
    reported();

    conversation.steps = texts(9);
    failure = (offset) => (offset <= 6 ? invalid() : undefined);
    await pass(200);
    expect(reported()).toEqual([
      [
        "steps",
        5,
        [placeholder("invalid UTF-8"), placeholder("invalid UTF-8")],
      ],
    ]);
    await pass(200);
    expect(reported()).toEqual([["steps", 7, texts(2, 7)]]);
  });

  it("follows the known steps after one that became unreadable", async () => {
    const onHidden = vi.fn();
    const { reported } = follow(undefined, { onHidden });
    await pass(0);
    reported();

    failure = (offset) => (offset <= 2 ? invalid() : undefined);
    await pass(200);
    expect(reported()).toEqual([]);
    expect(onHidden.mock.calls).toEqual([[3]]);
    conversation.steps[4] = "step 4, longer";
    await pass(200);
    expect(reported()).toEqual([["steps", 3, ["step 3", "step 4, longer"]]]);
  });

  it("hides nothing while the Language Server cannot tell the length", async () => {
    const onHidden = vi.fn();
    const { reported } = follow(undefined, { onHidden });
    await pass(0);
    reported();
    failure = () => new RPCError("invalid UTF-8", "internal");
    getStepCount.mockResolvedValue({ count: 0, instance: undefined });
    await pass(1000);
    expect(onHidden).not.toHaveBeenCalled();
    failure = () => undefined;
    await pass(200);
    expect(reported()).toEqual([["steps", 0, texts(5)]]);
  });

  it("comes to rest after a last step that is too large", async () => {
    const { reported } = follow();
    await pass(0);

    conversation = { status: IDLE, steps: texts(6) };
    failure = (offset) => (offset <= 5 ? oversized(5) : undefined);
    await pass(6000);
    expect(reported().at(-1)).toEqual(["running", false]);
    await pass(5000);
    expect(reported()).toEqual([]);
  });

  it("reports nothing for any other error, but still sees the end of the run", async () => {
    failure = () => new RPCError("internal", "internal");
    const { reported } = follow();
    await pass(1000);

    expect(reported()).toEqual([
      ["ready", 5],
      ["running", true],
    ]);

    conversation.status = IDLE;
    await pass(5000);
    expect(reported()).toEqual([["running", false]]);
  });
});

describe("an undo", () => {
  it.each([
    [30, 9],
    [12, 0],
  ])(
    "is reported at once when %i of 60 steps are left",
    async (left, offset) => {
      conversation.steps = texts(60);
      const { reported } = follow();
      await pass(500);
      reported();

      conversation.steps = texts(left);
      await pass(500);
      expect(reported()).toEqual([
        ["steps", offset, texts(left - offset, offset)],
      ]);
      await pass(5000);
      expect(reported()).toEqual([]);
    },
  );

  it("is reported when somebody goes on from there before Porta looks", async () => {
    conversation = { status: RUNNING, steps: texts(60) };
    const { reported } = follow();
    await pass(300);
    reported();

    conversation.steps = [...texts(20), "another question", "another answer"];
    await pass(600);
    expect(reported()).toContainEqual([
      "steps",
      2,
      conversation.steps.slice(2),
    ]);
  });

  it("is reported after a failure, and after steps that could not be read", async () => {
    conversation = { status: RUNNING, steps: texts(60) };
    failure = (offset) => (offset <= 57 ? oversized(57) : undefined);
    const { reported } = follow();
    await pass(6000);
    conversation.status = IDLE;
    await pass(1000);
    expect(reported().at(-1)).toEqual(["running", false]);

    conversation.steps = texts(30);
    failure = () => new RPCError("gone", "unavailable");
    await pass(1500);
    expect(reported()).not.toContainEqual(expect.arrayContaining(["steps"]));
    failure = () => undefined;
    await pass(1000);
    expect(reported()).toContainEqual(["steps", 9, texts(21, 9)]);
  });
});

describe("what a client can ask for", () => {
  it("catches up from an offset without changing the state", async () => {
    conversation.steps = texts(30);
    const { stream, reported } = follow();
    await pass(0);
    reported();

    // The steps before it can have changed while the client was away.
    stream.sync(28);
    await pass(0);
    expect(reported()).toEqual([["steps", 8, texts(22, 8)]]);

    stream.sync(30);
    await pass(3000);
    expect(reported()).toEqual([["steps", 10, texts(20, 10)]]);
  });

  it("leaves nothing out when the client asks before the first answer", async () => {
    conversation = { status: RUNNING, steps: texts(60) };
    const { stream, reported } = follow();
    // The answer comes after the first look of the stream itself.
    delay = 500;
    stream.sync(15);
    delay = 0;
    await pass(1000);
    expect(reported().slice(0, 3)).toEqual([
      ["ready", 60],
      ["running", true],
      ["steps", 0, texts(60)],
    ]);
  });

  it.each([
    ["finds steps", undefined, 200],
    ["fails", oversized(55), 200],
    // Finding the next step that works takes 1.5 s longer.
    ["goes on after invalid text", invalid(), 1800],
  ])(
    "drops a look from before the client asked, even if it %s",
    async (_, error, ms) => {
      conversation = { status: RUNNING, steps: texts(60) };
      const { stream, reported } = follow();
      await pass(100);
      delay = 300;
      failure = (offset) => (offset === 40 ? error : undefined);
      await pass(ms);
      reported();

      stream.sync(15);
      await pass(250);
      expect(reported()).toEqual([]);
      await pass(100);
      expect(reported()).toEqual([["steps", 0, texts(60)]]);
    },
  );

  it("goes back over steps that could not be read when the client misses them", async () => {
    conversation = { status: RUNNING, steps: texts(30) };
    failure = (offset) => (offset <= 25 ? oversized(25) : undefined);
    const { stream, reported } = follow();
    await pass(400);
    reported();

    stream.sync(12);
    await pass(0);
    const [[, offset, placeholders]] = reported() as [
      [string, number, unknown[]],
    ];
    expect(offset).toBe(12);
    expect(placeholders).toHaveLength(14);
    await pass(200);
    expect(reported()).toEqual([["steps", 26, texts(4, 26)]]);
  });

  it("sends everything again, even from before a bad step", async () => {
    conversation = { status: IDLE, steps: texts(30) };
    failure = (offset) => (offset <= 3 ? oversized(3) : undefined);
    const { stream, reported } = follow();
    await pass(0);
    stream.sync(0);
    await pass(0);
    stream.sync(4);
    await pass(0);
    reported();
    failure = () => undefined;

    stream.refresh();
    await pass(0);
    expect(reported()).toEqual([
      ["running", true],
      ["steps", 0, texts(30)],
    ]);
  });

  it.each([IDLE, RUNNING])(
    "leaves no timer behind when the status is %s",
    async (status) => {
      conversation = { status, steps: texts(1) };
      const { stream } = follow();
      await pass(100);
      expect(vi.getTimerCount()).toBe(1);

      stream.stop();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([
    ["its first request", "GetCascadeTrajectory", 1, RUNNING],
    ["a look for changes", "GetCascadeTrajectory", 2, IDLE],
    ["a poll", "GetCascadeTrajectorySteps", 2, RUNNING],
    ["a poll that fails", "GetCascadeTrajectorySteps", 2, RUNNING],
    ["the check for the end of a run", "GetCascadeTrajectory", 2, RUNNING],
  ])("stops completely during %s", async (name, method, request, status) => {
    const listeners = conversationSignals.listenerCount("activate");
    conversation = { status, steps: texts(1) };
    const answer = rpcForConversation.getMockImplementation()!;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    rpcForConversation.mockImplementation(async (...args) => {
      if (args[0] === method && callCount(method) === request) await held;
      return answer(...args);
    });
    const { stream, reported } = follow();
    expect(conversationSignals.listenerCount("activate")).toBe(listeners + 1);
    while (callCount(method) < request) await pass(100);
    reported();

    // The answer has news, but nobody wants them any more.
    conversation = {
      status: status === IDLE ? RUNNING : IDLE,
      steps: texts(2),
    };
    if (name === "a poll that fails") failure = () => oversized(1);
    const calls = rpcForConversation.mock.calls.length;
    stream.stop();
    release();
    activate();
    stream.sync(0);
    stream.refresh();
    await pass(0);
    expect(vi.getTimerCount()).toBe(0);
    await pass(10_000);

    expect(reported()).toEqual([]);
    expect(rpcForConversation).toHaveBeenCalledTimes(calls);
    expect(conversationSignals.listenerCount("activate")).toBe(listeners);
  });

  it.each(["ready", "running", "steps", "idle"])(
    "can be stopped by the listener when it reports: %s",
    async (last) => {
      conversation = { status: RUNNING, steps: texts(1) };
      const reports: string[] = [];
      const report = (name: string) => {
        reports.push(name);
        if (name === last) stream.stop();
      };
      const stream = followSteps(
        "c-1",
        {
          onReady: () => report("ready"),
          onSteps: () => report("steps"),
          onStatus: (running) => report(running ? "running" : "idle"),
        },
        { label: "ws:c-1" },
      );
      streams.push(stream);
      await pass(1000);
      conversation.status = IDLE;
      await pass(10_000);

      expect(reports.indexOf(last)).toBe(reports.length - 1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe("the stream", () => {
  it("marks the messages that were sent from Porta", async () => {
    const step = {
      type: "CORTEX_STEP_TYPE_USER_INPUT",
      userInput: { items: [{ text: "Go" }] },
    };
    conversation = { status: RUNNING, steps: [step] };
    messageTracker.trackPendingMessage("c-1", "opt-1", 0);
    const { reported } = follow();
    await pass(0);
    messageTracker.clearConversation("c-1");

    expect(reported()).toContainEqual([
      "steps",
      0,
      [{ ...step, clientMessageId: "opt-1" }],
    ]);
  });

  it.each([undefined, "antigravity-ide"])(
    "lets any Language Server answer that belongs to the chosen app: %s",
    async (targetApp) => {
      conversation = { status: RUNNING, steps: texts(3) };
      failure = () => new RPCError("invalid UTF-8", "internal");
      follow(targetApp);
      await pass(0);

      const chosen = targetApp ? [targetApp] : [];
      expect(rpcForConversation.mock.calls.slice(0, 2)).toEqual([
        [
          "GetCascadeTrajectory",
          "c-1",
          { cascadeId: "c-1" },
          undefined,
          true,
          ...chosen,
        ],
        [
          "GetCascadeTrajectorySteps",
          "c-1",
          { cascadeId: "c-1", stepOffset: 0 },
          undefined,
          true,
          ...chosen,
        ],
      ]);
      expect(getStepCount).toHaveBeenCalledWith(
        "c-1",
        undefined,
        true,
        targetApp,
      );
    },
  );

  it("logs its state, and never keeps the process alive", async () => {
    const setTimeout = vi.spyOn(globalThis, "setTimeout");
    conversation.steps = texts(1);
    follow();
    await pass(0);
    activate();
    await pass(6000);

    expect(vi.mocked(console.log).mock.calls).toEqual([
      [`[ws:c-1] ready stepCount=1 status=${IDLE}`],
      ["[ws:c-1] → ACTIVE"],
      ["[ws:c-1] → IDLE"],
    ]);
    const timers = setTimeout.mock.results.map(
      ({ value }) => value as NodeJS.Timeout,
    );
    expect(timers.length).toBeGreaterThan(0);
    expect(timers.filter((timer) => timer.hasRef())).toEqual([]);
  });
});

describe("step recovery", () => {
  it("skips overlap before a known poison offset", () => {
    const delta = buildRecoverableStepDelta(
      105,
      0,
      101,
      "Language Server: step exceeds 4MB protobuf limit",
    );

    expect(delta.steps).toHaveLength(0);
    expect(delta.nextEndOffset).toBe(105);
    expect(delta.nextMinFetchOffset).toBe(101);
    expect(getActivePollFetchOffset(105, delta.nextMinFetchOffset, true)).toBe(
      101,
    );
  });

  it("emits placeholders only for unseen bad steps", () => {
    const delta = buildRecoverableStepDelta(
      100,
      0,
      101,
      "Language Server: step exceeds 4MB protobuf limit",
    );

    expect(delta.offset).toBe(100);
    expect(delta.steps).toHaveLength(1);
    expect(delta.steps[0].userInput?.items?.[0]?.text).toContain("4MB");
    expect(delta.nextEndOffset).toBe(101);
    expect(delta.nextMinFetchOffset).toBe(101);
    expect(delta.grew).toBe(true);
  });

  it("honors the poison floor even when no overlap is requested", () => {
    expect(getActivePollFetchOffset(10, 14, false)).toBe(14);
  });

  it("activates idle polling when an external run is active", () => {
    expect(
      shouldActivateIdlePolling(12, "CASCADE_RUN_STATUS_RUNNING", 12),
    ).toBe(true);
  });

  it("activates idle polling when externally-added steps appear", () => {
    expect(shouldActivateIdlePolling(12, "CASCADE_RUN_STATUS_IDLE", 13)).toBe(
      true,
    );
  });

  it("stays idle when no external progress is visible", () => {
    expect(shouldActivateIdlePolling(12, "CASCADE_RUN_STATUS_IDLE", 12)).toBe(
      false,
    );
  });
});
