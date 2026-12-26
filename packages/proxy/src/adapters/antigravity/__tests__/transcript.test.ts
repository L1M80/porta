import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptItem } from "../../../contract/index.js";
import { RPCError } from "../../../rpc.js";
import { buildInteraction } from "../approvals.js";

const { rpcForConversation } = vi.hoisted(() => ({
  rpcForConversation: vi.fn(),
}));

vi.mock("../../../routing.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  rpcForConversation,
}));

const { WindowTranslator } = await import("../transcript.js");

const marker = { type: "CORTEX_STEP_TYPE_INVOKE_SUBAGENT" };
const planned = (...roles: string[]) => ({
  type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
  plannerResponse: {
    toolCalls: roles.map((Role) => ({
      name: "invoke_subagent",
      argumentsJson: JSON.stringify({ Role }),
    })),
  },
});
const text = (value: string) => ({
  type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
  plannerResponse: { modifiedResponse: value },
});
const command = {
  type: "CORTEX_STEP_TYPE_RUN_COMMAND",
  runCommand: { commandLine: "ls" },
};

/** The conversation as the Language Server has it. */
let transcript: unknown[];

function commands(count: number): unknown[] {
  return Array.from({ length: count }, () => command);
}

/** Translates the steps from an offset on, as the stream does. */
function translate(
  translator: InstanceType<typeof WindowTranslator>,
  offset: number,
  end = transcript.length,
) {
  return translator.translate(offset, transcript.slice(offset, end));
}

function roles(items: TranscriptItem[]): string[] {
  return items.flatMap((item) =>
    item.kind === "subagent" ? item.agents.map(({ role }) => role) : [],
  );
}

beforeEach(() => {
  rpcForConversation
    .mockReset()
    .mockImplementation(
      async (_method, _id, { stepOffset }: { stepOffset: number }) => ({
        steps: transcript.slice(stepOffset),
      }),
    );
});

describe("a window that starts between a call and its marker", () => {
  it("gets the details from the 20 steps before it, which it fetches once", async () => {
    transcript = [
      ...commands(35),
      planned("First", "Second"),
      marker,
      marker,
      ...commands(5),
    ];
    const translator = new WindowTranslator("c-1");

    const items = await translate(translator, 37);
    expect(items).toHaveLength(6);
    expect(roles(items)).toEqual(["Second"]);
    expect(rpcForConversation.mock.calls).toEqual([
      [
        "GetCascadeTrajectorySteps",
        "c-1",
        { cascadeId: "c-1", stepOffset: 17 },
        undefined,
        true,
      ],
    ]);

    // The same window comes back on every poll, and moves on as steps appear.
    expect(roles(await translate(translator, 37))).toEqual(["Second"]);
    transcript.push(command);
    expect(roles(await translate(translator, 38))).toEqual([]);
    expect(roles(await translate(translator, 36))).toEqual(["First", "Second"]);
    expect(rpcForConversation).toHaveBeenCalledTimes(1);
  });

  it("asks the chosen app", async () => {
    transcript = [planned("Reviewer"), marker];
    // Exactly the steps before the window are enough.
    rpcForConversation.mockResolvedValue({ steps: [planned("Reviewer")] });

    expect(
      roles(await translate(new WindowTranslator("c-1", "antigravity-ide"), 1)),
    ).toEqual(["Reviewer"]);
    expect(rpcForConversation).toHaveBeenCalledWith(
      "GetCascadeTrajectorySteps",
      "c-1",
      { cascadeId: "c-1", stepOffset: 0 },
      undefined,
      true,
      "antigravity-ide",
    );
  });

  it("reads on when the Language Server sends only a few steps at once", async () => {
    transcript = [...commands(19), planned("Reviewer"), marker];
    rpcForConversation.mockImplementation(
      async (_method, _id, { stepOffset }: { stepOffset: number }) => ({
        steps: transcript.slice(stepOffset, stepOffset + 7),
      }),
    );
    const translator = new WindowTranslator("c-1");

    expect(roles(await translate(translator, 20))).toEqual(["Reviewer"]);
    expect(rpcForConversation).toHaveBeenCalledTimes(3);
    await translate(translator, 20);
    expect(rpcForConversation).toHaveBeenCalledTimes(3);
  });

  it("uses what earlier windows showed instead of asking", async () => {
    transcript = [...commands(30), planned("First", "Second"), marker];
    const translator = new WindowTranslator("c-1");
    await translate(translator, 12);

    // One new step at a time pushes the call out of a window of 20 steps.
    transcript.push(...commands(18), marker);
    for (let end = 32; end <= transcript.length; end++) {
      const items = await translate(translator, end - 20, end);
      const position = end - 20;
      const shown = [31, 50].filter((at) => at >= position && at < end);
      expect(roles(items), `${position} to ${end}`).toEqual(
        shown.map((at) => (at === 31 ? "First" : "Second")),
      );
    }
    expect(rpcForConversation).not.toHaveBeenCalled();
  });

  it("does not take a call from before a gap in what it has seen", async () => {
    transcript = [
      planned("Wrong"),
      ...commands(49),
      planned("Reviewer"),
      marker,
    ];
    const translator = new WindowTranslator("c-1");
    await translate(translator, 0, 10);

    expect(roles(await translate(translator, 51))).toEqual(["Reviewer"]);
    expect(rpcForConversation).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "the lookup fails",
      [() => Promise.reject(new RPCError("gone", "unavailable"))],
    ],
    ["nothing comes back", [() => Promise.resolve({})]],
    // These steps end before the window, so nobody knows what is in between.
    [
      "too few steps come back",
      [
        () => Promise.resolve({ steps: [planned("Wrong"), ...commands(3)] }),
        () => Promise.resolve({}),
      ],
    ],
  ])(
    "shows the marker without details when %s, and does not ask again",
    async (_name, answers) => {
      transcript = [
        ...commands(35),
        planned("Reviewer"),
        marker,
        ...commands(3),
      ];
      for (const answer of answers)
        rpcForConversation.mockImplementationOnce(answer);
      const translator = new WindowTranslator("c-1");

      for (const offset of [36, 36, 37, 36]) {
        const items = await translate(translator, offset);
        expect(roles(items)).toEqual(offset === 36 ? ["Subagent"] : []);
      }
      expect(rpcForConversation).toHaveBeenCalledTimes(answers.length);
    },
  );
});

it("answers a request at its place in the whole transcript", async () => {
  transcript = [
    ...commands(37),
    {
      status: "CORTEX_STEP_STATUS_WAITING",
      metadata: { sourceTrajectoryStepInfo: { trajectoryId: "traj-1" } },
      requestedInteraction: {
        permission: { resource: { action: "read_url" } },
      },
    },
  ];
  const [item] = await translate(new WindowTranslator("c-1"), 37);

  expect(
    item.kind === "approval" &&
      buildInteraction(item.request.id, { optionId: "allow" }),
  ).toMatchObject({ stepIndex: 37 });
});

describe("a window that needs no lookup", () => {
  it("follows directly on the one before", async () => {
    transcript = [...commands(29), planned("Reviewer"), marker];
    const translator = new WindowTranslator("c-1");
    await translate(translator, 0, 30);

    expect(roles(await translate(translator, 30))).toEqual(["Reviewer"]);
    expect(rpcForConversation).not.toHaveBeenCalled();
  });

  it.each([
    ["starts at the first step", [marker], 0],
    ["contains the response", [command, planned("Reviewer"), marker], 1],
    ["has no marker", [command, command], 1],
    [
      "has a marker that carries its own call",
      [
        command,
        {
          ...marker,
          metadata: {
            toolCall: { name: "invoke_subagent", argumentsJson: "{}" },
          },
        },
      ],
      1,
    ],
    [
      "has a marker only after another response",
      [command, text("Hi"), marker],
      1,
    ],
  ])("%s", async (_name, steps, offset) => {
    transcript = steps;
    const items = await translate(new WindowTranslator("c-1"), offset);

    expect(items).toHaveLength(steps.length - offset);
    expect(rpcForConversation).not.toHaveBeenCalled();
  });
});
