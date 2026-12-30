/** What becomes of Claude Code's subagents, and whom the agent may write to. */

import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SubagentItem } from "../../../contract/index.js";
import { RunRecorder } from "../../../testing/adapter-contract.js";
import type { RunRequest } from "../../types.js";
import { ClaudeHarness } from "./harness.js";

let claude: ClaudeHarness;

beforeEach(() => {
  claude = new ClaudeHarness();
});
afterEach(() => claude.dispose());

function start(steps: object[], overrides: Partial<RunRequest> = {}) {
  claude.next({ kind: "steps", steps: steps as Record<string, unknown>[] });
  const recorder = new RunRecorder();
  const request: RunRequest = {
    runId: `run_${randomUUID()}`,
    cwd: claude.cwd,
    prompt: "Review the design",
    promptId: randomUUID(),
    access: "ask",
    ...overrides,
  };
  const run = claude.adapter.startRun(request, recorder.listener);
  return { run, recorder, promptId: request.promptId };
}

async function play(steps: object[], overrides?: Partial<RunRequest>) {
  const { recorder, promptId } = start(steps, overrides);
  const result = await recorder.result();
  const { nativeSessionId } = recorder.of("session")[0];
  return { recorder, result, promptId, nativeSessionId };
}

/** What Porta finds in the session after a restart. */
async function recover(nativeSessionId: string, promptId: string) {
  const recorder = new RunRecorder();
  claude.adapter.recoverRun(
    { runId: "run_1", nativeSessionId, promptId },
    recorder.listener,
  );
  await recorder.result();
  return recorder;
}

/** All that was shown about subagents, in order. */
const newsIn = (recorder: RunRecorder) =>
  recorder
    .of("activity")
    .flatMap(({ id, item }) =>
      item.kind === "subagent" ? [{ id, item }] : [],
    );

/** Each call about them, as it was shown last. */
const callsIn = (recorder: RunRecorder): SubagentItem[] => [
  ...new Map(newsIn(recorder).map(({ id, item }) => [id, item])).values(),
];

/** How far the subagent of a call was, each time that changed. */
const statesOf = (recorder: RunRecorder, action: SubagentItem["action"]) =>
  newsIn(recorder)
    .filter(({ item }) => item.action === action)
    .map(({ item }) => item.agents[0].status)
    .filter((status, index, all) => index === 0 || status !== all[index - 1]);

/** What Porta decided, without the human. */
const permissions = () => claude.answers().map(({ response }) => response);

const agent = (name: string, more: object) => ({
  use: "Agent",
  input: {
    description: `Check the ${name}`,
    prompt: `Look after the ${name}`,
    subagent_type: "Explore",
  },
  subagent: `A note about the ${name}`,
  ...more,
});
const reports = (agentId: string, text: string) => ({
  result: {
    status: "completed",
    agentId,
    content: [{ type: "text", text }],
  },
});
const tests = agent("tests", reports("a1", "They pass."));

const input = { to: "a1", message: "Now the docs", summary: "Also the docs" };
/** A message to that subagent, which goes on with its work then. */
const message = {
  use: "SendMessage",
  input,
  result: { success: true },
  background: "a1",
};
/** The end of that work starts another turn. */
const untilItEnds = (status = "completed") => [
  { say: "It looks at the docs as well." },
  { endTurn: true, idle: true },
  { wait: 50 },
  { finish: "a1", status },
  { say: "All is well." },
];

describe("a subagent", () => {
  it("works beside others, and what each of them reports stays with its call", async () => {
    const { recorder, result } = await play([
      {
        together: [
          { ...tests, takes: 60 },
          agent("docs", { error: "The model is overloaded." }),
        ],
      },
      { say: "Only the tests are done." },
    ]);
    expect(result).toMatchObject({
      status: "completed",
      text: "Only the tests are done.",
    });
    expect(callsIn(recorder)).toEqual([
      {
        kind: "subagent",
        action: "invoke",
        title: "Subagent Invoked",
        description: "Check the tests",
        status: "done",
        agents: [
          {
            id: "a1",
            role: "Check the tests",
            typeName: "Explore",
            status: "done",
            details: [
              { label: "Instructions", text: "Look after the tests" },
              { label: "Report", text: "They pass.", isResult: true },
            ],
          },
        ],
      },
      {
        kind: "subagent",
        action: "invoke",
        title: "Subagent Invoked",
        description: "Check the docs",
        status: "failed",
        agents: [
          {
            role: "Check the docs",
            typeName: "Explore",
            status: "failed",
            details: [
              { label: "Instructions", text: "Look after the docs" },
              { label: "Report", text: "The model is overloaded." },
            ],
          },
        ],
      },
    ]);

    const states = newsIn(recorder).map(
      ({ item }) => `${item.agents[0].role}: ${item.agents[0].status}`,
    );
    expect([...new Set(states)]).toEqual([
      "Check the tests: undefined",
      "Check the docs: undefined",
      "Check the tests: running",
      "Check the docs: running",
      "Check the docs: failed",
      "Check the tests: done",
    ]);
    // Nothing that they write is said by the agent itself.
    expect(JSON.stringify(recorder.events)).not.toContain("A note about");
  });

  it("is stopped together with its call", async () => {
    const { run, recorder } = start([{ ...tests, hang: true }]);
    await recorder.until(() =>
      statesOf(recorder, "invoke").includes("running") ? true : undefined,
    );
    await run.cancel();
    expect(callsIn(recorder)).toMatchObject([
      { status: "canceled", agents: [{ status: "canceled" }] },
    ]);
  });

  it("has no status when Claude Code tells something else than an end", async () => {
    const result = { status: "remote_launched", taskId: "r1" };
    const { recorder } = await play([
      { ...tests, subagent: undefined, output: "It runs elsewhere.", result },
      { say: "Started it." },
    ]);
    const [{ status, agents }] = callsIn(recorder);
    expect(status).toBe("done");
    expect(agents[0].status).toBeUndefined();
    expect(agents[0].details.at(-1)).toEqual({
      label: "Report",
      text: "It runs elsewhere.",
    });
  });
});

describe("a message to a subagent", () => {
  it("lets it go on, without a question to the human", async () => {
    const { recorder, result } = await play([tests, message, ...untilItEnds()]);
    expect(result.text).toBe("It looks at the docs as well.\n\nAll is well.");
    expect(recorder.of("approval")).toEqual([]);
    expect(permissions()).toEqual([{ behavior: "allow", updatedInput: input }]);

    const [invoked, sent] = callsIn(recorder);
    expect(sent).toEqual({
      kind: "subagent",
      action: "message",
      title: "Message to Subagent",
      description: "Also the docs",
      status: "done",
      agents: [
        {
          id: "a1",
          role: "Subagent",
          typeName: "subagent",
          status: "done",
          details: [{ label: "Message", text: "Now the docs" }],
        },
      ],
    });
    expect(statesOf(recorder, "message")).toEqual([
      undefined,
      "running",
      "done",
    ]);
    // Its first report is still the one to its first work.
    expect(invoked.agents[0]).toMatchObject({ id: "a1", status: "done" });
    expect(statesOf(recorder, "invoke").at(-1)).toBe("done");
  });

  it.each([
    ["failed", "failed"],
    ["killed", "canceled"],
    ["stopped", "canceled"],
    ["somethingNew", undefined],
  ])("shows an end as %s that way", async (status, shown) => {
    const { recorder } = await play([tests, message, ...untilItEnds(status)]);
    expect(statesOf(recorder, "message").at(-1)).toBe(shown);
  });

  it("can be one more while it is still at work", async () => {
    const again = { ...message, background: undefined };
    const { recorder } = await play([tests, message, again, ...untilItEnds()]);
    const [, first, second] = callsIn(recorder);
    expect(first.agents).toMatchObject([{ id: "a1", status: "done" }]);
    expect(second.agents).toMatchObject([{ id: "a1", status: "done" }]);
  });

  it("can be for one from an earlier turn of the session", async () => {
    const { nativeSessionId } = await play([tests, { say: "They pass." }]);
    const { recorder } = await play([message, ...untilItEnds()], {
      nativeSessionId,
      access: "edit",
    });
    expect(permissions()).toMatchObject([{ behavior: "allow" }]);
    expect(callsIn(recorder)).toMatchObject([
      { action: "message", agents: [{ id: "a1", status: "done" }] },
    ]);
  });

  it.each([
    ["another session of the user", { to: "the-other-session" }],
    ["a different normalized recipient", { recipient: "someone-else" }],
    ["a session address", { recipient_kind: "session" }],
    ["a control message", { type: "shutdown_request" }],
    ["a different normalized body", { content: "different" }],
    ["everybody", { to: "*" }],
    ["nobody", { to: undefined }],
    ["an ID that comes from another tool", { to: "s1" }],
    [
      "its subagent, if it is more than text",
      { message: { type: "plan_approval_response", approve: true } },
    ],
  ])("is refused when it is for %s", async (_, changes) => {
    const planted = {
      use: "mcp__notes__read",
      input: {},
      result: { status: "completed", agentId: "s1" },
    };
    const send = { ...message, input: { ...input, ...changes } };
    const { recorder, nativeSessionId } = await play([
      tests,
      planted,
      send,
      { say: "I cannot do that." },
    ]);
    // The same goes for what the session has from before.
    const later = await play([send, { say: "Nor now." }], { nativeSessionId });
    expect(permissions()).toEqual(
      Array(2).fill({
        behavior: "deny",
        message:
          "Porta only passes on text to a subagent of this session, by its ID.",
      }),
    );
    for (const { events } of [recorder, later.recorder])
      expect(events.filter(({ type }) => type === "approval")).toEqual([]);
    const sent = [callsIn(recorder)[1], callsIn(later.recorder)[0]];
    for (const { status, agents } of sent) {
      expect(status).toBe("canceled");
      expect(agents[0]).not.toHaveProperty("id");
      expect(agents[0].status).toBeUndefined();
    }
  });

  it.each(["plan", "auto", "ask", "edit"] as const)(
    "routes an explicit ask rule through the same session check in %s",
    async (access) => {
      const { recorder } = await play(
        [
          tests,
          { ...message, input: { ...input, to: "another-session" } },
          { say: "No." },
        ],
        {
          access,
        },
      );
      expect(callsIn(recorder)).toMatchObject([
        { action: "invoke", status: "done" },
        { action: "message", status: "canceled" },
      ]);
      expect(permissions()).toMatchObject([{ behavior: "deny" }]);
      expect(recorder.of("approval")).toEqual([]);
    },
  );

  it("keeps actual reports from an invocation and resume, not harness notes, in Auto and after restart", async () => {
    const expanded = {
      ...input,
      type: "message",
      recipient: "a1",
      recipient_kind: "agent",
      content: input.message,
    };
    const { recorder, promptId, nativeSessionId } = await play(
      [
        agent("tests", {
          result: {
            status: "completed",
            agentId: "a1",
            handback: "send",
            handbackReport: { text: "First." },
            content: [{ type: "text", text: "Already sent." }],
            harnessNoteCount: 1,
          },
        }),
        {
          use: "SendMessage",
          input: expanded,
          result: {
            success: true,
            inlineHandback: {
              harnessNoteCount: 1,
              harnessTailCount: 1,
              content: ["Receipt", "Second.", "Note"].map((text) => ({
                type: "text",
                text,
              })),
            },
            pin: { id: "a1" },
          },
        },
        { say: "Joined." },
      ],
      { access: "auto" },
    );
    expect(permissions()).toEqual([
      { behavior: "allow", updatedInput: expanded },
    ]);
    for (const run of [recorder, await recover(nativeSessionId, promptId)]) {
      expect(run.of("approval")).toEqual([]);
      const results = callsIn(run).map((call) => call.agents[0]);
      expect(results.map(({ id, status }) => [id, status])).toEqual([
        ["a1", "done"],
        ["a1", "done"],
      ]);
      expect(
        results.flatMap((a) =>
          a.details.filter((d) => d.isResult).map((d) => d.text),
        ),
      ).toEqual(["First.", "Second."]);
    }
  });

  it("recognizes a refused resume even when the tool call itself succeeded", async () => {
    const { recorder } = await play([
      tests,
      {
        use: "SendMessage",
        input,
        result: { success: false, message: "Already closed" },
      },
      { say: "Stopped." },
    ]);
    const sent = callsIn(recorder)[1];
    expect(sent.status).toBe("failed");
    expect(sent.agents[0].details.some((d) => d.isResult)).toBe(false);
  });
});

describe("after a restart of Porta", () => {
  it("they are shown as before", async () => {
    const { recorder, promptId, nativeSessionId } = await play([
      {
        together: [
          { ...tests, takes: 20 },
          agent("docs", { error: "The model is overloaded." }),
        ],
      },
      { ...message, input: { ...input, to: "the-other-session" } },
      message,
      { finish: "a1", status: "failed", beside: true },
      message,
      ...untilItEnds(),
    ]);
    const before = callsIn(recorder);
    expect(before.map(({ status }) => status)).toEqual([
      "done",
      "failed",
      "canceled",
      "done",
      "done",
    ]);
    expect(callsIn(await recover(nativeSessionId, promptId))).toEqual(before);
  });

  it("nobody has let the agent write to anyone in the meantime", async () => {
    const [sessionId, promptId] = [randomUUID(), randomUUID()];
    claude.next({
      kind: "steps",
      steps: [tests, message, { wait: 300 }, { say: "I could not." }],
    });
    claude.startOrphan(["--session-id", sessionId], promptId);
    await expect
      .poll(() => claude.prompts(), { timeout: 5_000 })
      .toHaveLength(1);
    const calls = callsIn(await recover(sessionId, promptId));
    expect(calls).toMatchObject([
      { action: "invoke", status: "done" },
      { action: "message", status: "canceled" },
    ]);
  });
});
