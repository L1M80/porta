/** What only the Codex adapter does. The contract suite covers the rest. */

import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubagentEntry, SubagentItem } from "../../../contract/index.js";
import { RunRecorder } from "../../../testing/adapter-contract.js";
import { picture } from "../../../testing/pictures.js";
import { stopUnconfirmed } from "../../types.js";
import { CodexConnection } from "../connection.js";
import type { OpenedThread } from "../protocol.js";
import {
  askTo,
  command,
  FakeCodex,
  recover,
  reply,
  script,
  start,
  until,
} from "./fake-codex.js";

let codex: FakeCodex;

beforeEach(() => {
  codex = new FakeCodex();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await codex.dispose();
});

const askToChangeFiles = {
  item: {
    type: "fileChange",
    status: "completed",
    changes: [
      { path: "/work/porta/a.ts", kind: { type: "add" }, diff: "one\n" },
      { path: "/work/porta/b.ts", kind: { type: "delete" }, diff: "two\n" },
      {
        path: "/work/porta/c.ts",
        kind: { type: "update", move_path: "/home/dev/.bashrc" },
        diff: "@@ -1 +1 @@\n-three\n+four\n",
      },
    ],
  },
  ask: { method: "item/fileChange/requestApproval", params: { reason: null } },
  yes: [{ say: "I changed them." }],
  no: [{ say: "I left them alone." }],
};
/** Settings that a session can have from another client. */
const settings = (
  sandbox: object,
  activePermissionProfile: object | null = null,
) => ({
  approvalPolicy: "never",
  approvalsReviewer: "auto_review",
  model: "the-users-model",
  sandbox,
  activePermissionProfile,
});
/** What clients answered to the requests of Codex. */
const answers = () => codex.sent().filter(({ method }) => !method);
/** How far each step is, and when Codex asks. */
const stepsOf = ({ events }: RunRecorder) =>
  events.flatMap((event) => {
    if (event.type === "approval") return ["asks"];
    return event.type === "activity" ? (event.item.status ?? []) : [];
  });

/** A subagent that looks after something, and gets a name for later steps. */
const spawn = (name: string, ...work: object[]) => ({
  tool: "spawnAgent",
  names: [name],
  prompt: `Look after the ${name}`,
  model: "mini",
  work,
});
const unfinished = [{ item: command("ls") }, { hang: true }];
/** Only a subagent uses tokens before Codex itself has answered. */
const hasBegun = (recorder: RunRecorder) =>
  recorder.until(() => recorder.of("usage")[0]);
/** Each call about subagents, as it was shown last. */
const callsIn = (recorder: RunRecorder): SubagentItem[] => [
  ...new Map(
    recorder
      .of("activity")
      .flatMap(({ id, item }) =>
        item.kind === "subagent" ? [[id, item] as const] : [],
      ),
  ).values(),
];
const resultsOf = ({ details }: SubagentEntry): string[] =>
  details.flatMap(({ text, isResult }) => (isResult ? [text] : []));

/** Turns that were made later, in another client. */
const laterTurns = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `turn-${index}`,
    status: "completed",
    items: [
      {
        type: "agentMessage",
        id: `m${index}`,
        text: `Answer ${index}`,
        phase: null,
      },
    ],
    error: null,
    startedAt: 1_700_000_000 + index,
    completedAt: 1_700_000_000 + index,
  }));

/** Takes over the next request with this method, whoever sends it. */
function onNext(
  method: string,
  work: (send: () => Promise<unknown>, from: CodexConnection) => unknown,
): void {
  const { request } = CodexConnection.prototype;
  let isDue = true;
  vi.spyOn(CodexConnection.prototype, "request").mockImplementation(
    async function (this: CodexConnection, name: string, params: object) {
      const send = () => request.call(this, name, params);
      if (name !== method || !isDue) return send();
      isDue = false;
      return work(send, this);
    } as typeof request,
  );
}

/** The request arrives, but the connection ends before its answer does. */
const loseAnswer = (send: () => Promise<unknown>, from: CodexConnection) => {
  const answer = send();
  void from.close();
  return answer;
};

describe("a session of the user", () => {
  it.each([
    ["policy", settings({ type: "dangerFullAccess" })],
    [
      "profile",
      settings({ type: "readOnly", networkAccess: false }, { id: "team" }),
    ],
  ])("gets its own %s back after a run", async (_, usersOwn) => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("One."));
    codex.edit(sessionId, { settings: usersOwn });
    await codex.complete(adapter, reply("Two."), {
      nativeSessionId: sessionId,
      access: "edit",
      model: "another-model",
    });

    const desktop = await codex.client();
    const opened = await desktop.connection.request<OpenedThread>(
      "thread/resume",
      {
        threadId: sessionId,
      },
    );
    expect(opened).toMatchObject(usersOwn);
  });

  it("is free again when the run reports its end", async () => {
    codex.next(reply("Done."));
    let running: number[] | undefined;
    const recorder = new RunRecorder();
    codex.adapter().startRun(
      {
        runId: "run_1",
        cwd: codex.cwd,
        prompt: "Hello",
        promptId: "p1",
        access: "ask",
      },
      (event) => {
        if (event.type === "finished") running = codex.running();
        recorder.listener(event);
      },
    );
    await recorder.result();
    expect(codex.started()).toHaveLength(1);
    expect(running).toEqual([]);
  });
});

it("lists its models as it shows them, and the one that the user has set", async () => {
  const adapter = codex.adapter();
  expect(await adapter.models()).toEqual({
    models: [
      {
        id: "gpt-6.3-astra",
        name: "GPT-6.3-Astra",
        efforts: [{ level: "low" }, { level: "ultra" }],
        description: "Our most capable and intuitive model.",
      },
      {
        id: "gpt-6.2-sol",
        name: "GPT-6.2-Sol",
        description: "Fast, go-to model for everyday work.",
      },
    ],
    usual: "gpt-6.3-astra",
  });
  codex.configure({ model: "gpt-6.2-sol" });
  expect((await adapter.models()).usual).toBe("gpt-6.2-sol");
});

it("sets effort only for the requested turn and restores the native setting", async () => {
  const adapter = codex.adapter();
  const { sessionId } = await codex.complete(adapter, reply("One."), {
    effort: "ultra",
  });
  await codex.complete(adapter, reply("Two."), { nativeSessionId: sessionId });
  const [first, second] = codex.sent("turn/start");
  expect(first.params).toHaveProperty("effort", "ultra");
  expect(second.params).not.toHaveProperty("effort");
  expect(codex.sent("thread/settings/update")[0].params).toHaveProperty(
    "effort",
    "medium",
  );
});

describe("access", () => {
  it("lets only the human approve unless they choose otherwise, whatever the user's own settings are", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("One."));
    await codex.complete(adapter, reply("Two."), {
      nativeSessionId: sessionId,
    });

    const turns = codex.sent("turn/start");
    expect(turns).toHaveLength(2);
    for (const { params } of turns) {
      expect(params).toMatchObject({
        approvalsReviewer: "user",
        approvalPolicy: "on-request",
      });
    }
    // With a sandbox here, Codex would trust the folder from then on.
    expect(codex.sent("thread/start")[0].params).toEqual({ cwd: codex.cwd });
  });

  it("gives write access to the project only with the level for edits", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("One."), {
      access: "ask",
    });
    await codex.complete(adapter, reply("Two."), {
      nativeSessionId: sessionId,
      access: "edit",
    });

    const [ask, edit] = codex
      .sent("turn/start")
      .map(({ params }) => params?.sandboxPolicy);
    expect(ask).toEqual({ type: "readOnly", networkAccess: false });
    expect(edit).toMatchObject({
      type: "workspaceWrite",
      networkAccess: false,
    });
  });

  it.each([
    [
      "auto",
      {
        approvalPolicy: "on-request",
        approvalsReviewer: "auto_review",
        sandboxPolicy: { type: "workspaceWrite", networkAccess: false },
      },
    ],
    [
      "full",
      {
        approvalPolicy: "never",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "dangerFullAccess" },
      },
    ],
    // Codex has no such level, so it is careful.
    [
      "plan",
      {
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
      },
    ],
  ] as const)("knows the level %s", async (access, rules) => {
    await codex.complete(codex.adapter(), reply("Done."), { access });
    expect(codex.sent("turn/start")[0].params).toMatchObject(rules);
  });

  it("is called what Codex itself calls it", () => {
    const { accessLevels } = codex.adapter().capabilities;
    expect(accessLevels.map(({ level, name }) => [level, name])).toEqual([
      ["edit", "Ask for approval"],
      ["auto", "Approve for me"],
      ["full", "Full access"],
      ["ask", "Read Only"],
    ]);
  });

  const readOnly = { type: "readOnly", networkAccess: false };
  const writable = { type: "workspaceWrite", writableRoots: ["/work/shared"] };
  it.each([
    ["ask", "plain rules that fit", settings(readOnly), "on-request"],
    ["edit", "plain rules that fit", settings(writable), "on-request"],
    [
      "ask",
      "a profile that may write, and asks before everything",
      settings(writable, { id: "careful" }),
      "untrusted",
    ],
    [
      "edit",
      "a profile that may only read, and asks before edits",
      settings(readOnly, { id: "careful" }),
      "on-request",
    ],
    [
      "ask",
      "a wish to be asked before everything",
      { ...settings(readOnly), approvalPolicy: "untrusted" },
      "untrusted",
    ],
  ] as const)(
    "with the level %s keeps %s",
    async (access, _, usersOwn, approvalPolicy) => {
      const adapter = codex.adapter();
      const { sessionId } = await codex.complete(adapter, reply("One."));
      codex.edit(sessionId, { settings: usersOwn });
      await codex.complete(adapter, reply("Two."), {
        nativeSessionId: sessionId,
        access,
      });
      const [, { params }] = codex.sent("turn/start");
      expect(params).not.toHaveProperty("sandboxPolicy");
      expect(params?.approvalPolicy).toBe(approvalPolicy);
    },
  );

  it.each([
    ["ask", settings(writable, { id: ":workspace" }), "readOnly"],
    ["edit", settings(readOnly, { id: ":read-only" }), "workspaceWrite"],
    [
      "edit",
      settings({ type: "dangerFullAccess" }, { id: "careless" }),
      "workspaceWrite",
    ],
  ] as const)(
    "with the level %s replaces what does not fit",
    async (access, usersOwn, type) => {
      const adapter = codex.adapter();
      const { sessionId } = await codex.complete(adapter, reply("One."));
      codex.edit(sessionId, { settings: usersOwn });
      await codex.complete(adapter, reply("Two."), {
        nativeSessionId: sessionId,
        access,
      });
      expect(codex.sent("turn/start")[1].params).toMatchObject({
        approvalPolicy: "on-request",
        sandboxPolicy: { type, networkAccess: false },
      });
    },
  );
});

describe("a turn", () => {
  it("pins a live correction to the accepted turn and keeps the same access", async () => {
    codex.next(script({ hang: true }));
    const { recorder, run } = start(codex.adapter(), codex);
    const { nativeTurnId, canSteer } = await recorder.until(
      () => recorder.of("accepted")[0],
    );
    expect(canSteer).toBe(true);
    const update = {
      nativeTurnId,
      promptId: "update",
      context: "Context",
      prompt: "Also test it.",
    };
    expect(await run.steer!({ ...update, nativeTurnId: "stale" })).toBe(false);
    expect(await run.steer!(update)).toBe(true);
    await recorder.until(() => recorder.of("steer_started")[0]);
    expect(recorder.of("steer_started")).toEqual([
      { type: "steer_started", promptId: update.promptId },
    ]);
    expect(codex.sent("turn/steer").map((c) => c.params)).toEqual([
      {
        threadId: recorder.of("session")[0].nativeSessionId,
        expectedTurnId: nativeTurnId,
        input: [
          { type: "text", text: "Context\n\nAlso test it.", text_elements: [] },
        ],
        clientUserMessageId: "update",
      },
    ]);
    await run.cancel();
    await recorder.result();
    expect(await run.steer!(update)).toBe(false);
  });

  it("tells comments on the work from the answer", async () => {
    const { result, recorder } = await codex.complete(
      codex.adapter(),
      script(
        { say: "I look at the tests.", phase: "commentary" },
        { item: command("npm test") },
        { say: "They pass." },
        { say: "One more look.", phase: "commentary" },
        { say: "They really pass." },
      ),
    );
    expect(result).toEqual({ status: "completed", text: "They really pass." });
    expect(recorder.draft()).toBe("They really pass.");
    const items = recorder.of("activity").map(({ item }) => item);
    expect(
      items.map((item) => ("text" in item ? item.text : item.kind)),
    ).toEqual([
      "I look at the tests.",
      "command",
      "command",
      "They pass.",
      "One more look.",
    ]);
  });

  it("does not go on writing once a comment is done", async () => {
    const comment = { say: "I run the tests first.", phase: "commentary" };
    codex.next(script(comment, { hang: true }));
    const { recorder } = start(codex.adapter(), codex);
    await recorder.until(() => recorder.of("activity")[0]);
    expect(recorder.draft()).toBe("");
  });

  it("keeps an unfinished comment, but not as the answer", async () => {
    codex.next(
      script({ write: "I look at", phase: "commentary" }, { hang: true }),
    );
    const { run, recorder } = start(codex.adapter(), codex);
    await recorder.until(() => recorder.draft() === "I look at" || undefined);
    await run.cancel();

    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    expect(recorder.of("activity").at(-1)?.item).toEqual({
      kind: "agent_message",
      text: "I look at",
      status: "canceled",
    });
  });

  it("forgets half a message when Codex starts it over", async () => {
    const { result, recorder } = await codex.complete(
      codex.adapter(),
      script({ write: "They pa" }, { say: "They pass." }),
    );
    expect(result.text).toBe("They pass.");
    expect(recorder.of("activity")).toEqual([]);
  });

  it("takes a comment for the answer when there is nothing else", async () => {
    const adapter = codex.adapter();
    const { result, sessionId } = await codex.complete(
      adapter,
      script({ say: "All is well.", phase: "commentary" }),
    );
    expect(result).toEqual({ status: "completed", text: "All is well." });
    const history = await adapter.readSession(sessionId, { limit: 1 });
    expect(history?.turns[0].answer).toBe("All is well.");
  });

  it("uses only the final assistant answer for decisions, not commentary or a native plan", async () => {
    const adapter = codex.adapter();
    const text = 'Goal: plan {"tasks":[{"key":"a","title":"Other work"}]}';
    for (const phase of ["commentary", "partial_answer"]) {
      const note = await codex.complete(
        adapter,
        script({ say: "Preview.\n" + text, phase }),
        { finalOnly: true },
      );
      expect(note.result).toEqual({ status: "completed", text: "" });
    }
    const blocked = "Waiting for confirmation.\nGoal: blocked";
    const output = await codex.complete(
      adapter,
      script(
        { item: { type: "plan", text } },
        { say: blocked, phase: "final_answer" },
      ),
      { finalOnly: true },
    );
    expect(output.result).toEqual({ status: "completed", text: blocked });
  });

  it("counts the tokens of all its requests, but of no earlier turn, and not what comes from the cache", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("One."));
    const { recorder } = await codex.complete(
      adapter,
      script({ item: command("ls") }, { say: "Two." }),
      { nativeSessionId: sessionId },
    );
    expect(recorder.of("usage").map(({ usage }) => usage)).toEqual([
      { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
      { inputTokens: 200, outputTokens: 20, totalTokens: 220 },
    ]);
  });

  it.each([
    ["a new session", undefined],
    [
      "a copy of the session",
      {
        inputTokens: 7_000,
        cachedInputTokens: 6_000,
        outputTokens: 700,
        totalTokens: 7_700,
      },
    ],
  ])(
    "counts the tokens of a subagent as well, in %s",
    async (_, usedBefore) => {
      const steps = [{ item: command("ls") }, { say: "Two files." }];
      const { recorder } = await codex.complete(
        codex.adapter(),
        script({ spawn: steps, usage: usedBefore }, { say: "Two." }),
      );
      // The subagent made two of these requests.
      expect(recorder.of("usage").map(({ usage }) => usage)).toEqual([
        { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
        { inputTokens: 200, outputTokens: 20, totalTokens: 220 },
        { inputTokens: 300, outputTokens: 30, totalTokens: 330 },
      ]);
    },
  );

  it("says which command cannot go on after the answer", async () => {
    const { result, recorder } = await codex.complete(
      codex.adapter(),
      script(
        { item: command("npm test") },
        { item: command("npm run dev\nand more"), leaveRunning: true },
        { say: "It runs on port 5173." },
      ),
    );
    expect(result).toEqual({
      status: "completed",
      text: "It runs on port 5173.",
      notice:
        "This was still running when Codex answered, and Porta cannot keep it running: npm run dev…",
    });
    expect(recorder.of("activity").at(-1)?.item).toMatchObject({
      command: "npm run dev\nand more",
      status: "interrupted",
    });
  });

  it.each([
    ["usageLimitExceeded", "quota_exhausted"],
    ["rateLimitExceeded", "agent_error"],
    ["unauthorized", "agent_error"],
  ])(
    "uses the terminal Codex reason %s, not an account sample or text",
    async (codexErrorInfo, code) => {
      const { result } = await codex.complete(
        codex.adapter(),
        script({
          fail: "Usage limit reached",
          codexErrorInfo,
          rateLimits: {
            primary: { usedPercent: 100, resetsAt: 2_000_000_000 },
          },
        }),
      );
      expect(result.error?.code).toBe(code);
      expect(result.error?.resetAt).toBe(
        code === "quota_exhausted" ? new Date(2e12).toISOString() : undefined,
      );
    },
  );

  it("says what to do when Codex is not signed in", async () => {
    const message = "unexpected status 401 Unauthorized: Missing bearer";
    const { result } = await codex.complete(codex.adapter(), {
      kind: "fail",
      message,
    });
    expect(result.error).toEqual({
      code: "agent_error",
      message: `Codex is not signed in, or its key was refused. Run "codex login" in a terminal on its machine, and try again. ${message}`,
    });
  });

  it("goes on after an item it cannot read", async () => {
    const { result } = await codex.complete(
      codex.adapter(),
      script(
        { item: { type: "collabAgentToolCall", tool: "wait" } },
        { say: "Done." },
      ),
    );
    expect(result).toEqual({ status: "completed", text: "Done." });
  });

  it("leaves nothing behind when it was canceled before Codex was there", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("One."));
    const { run, recorder } = start(adapter, codex, {
      nativeSessionId: sessionId,
    });
    await run.cancel();
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    expect(codex.prompts()).toHaveLength(1);
  });

  it("starts in the full path of the folder", async () => {
    codex.next(reply("Done."));
    const cwd = join(codex.cwd, "/");
    await start(codex.adapter(), codex, { cwd }).recorder.result();
    expect(codex.sent("thread/start")[0].params).toEqual({ cwd: codex.cwd });
  });

  it("does not start in a folder that is not there", async () => {
    const adapter = codex.adapter();
    const cwd = join(codex.folder, "gone");
    await expect(adapter.checkFolder(cwd)).rejects.toThrow(cwd);
    const { recorder } = start(adapter, codex, { cwd });
    expect((await recorder.result()).error?.message).toContain(cwd);
    expect(codex.started()).toEqual([]);
  });
});

describe("a subagent", () => {
  it("works beside others, and what each of them says stays with its work", async () => {
    const { result, recorder } = await codex.complete(
      codex.adapter(),
      script(
        spawn("tests", { item: command("npm test") }, { say: "They pass." }),
        spawn("docs", { fail: "The model is overloaded." }),
        { tool: "wait", names: ["tests", "docs"] },
        { say: "Only the tests are done." },
      ),
    );
    expect(result).toEqual({
      status: "completed",
      text: "Only the tests are done.",
    });

    const [tests, docs, wait] = callsIn(recorder);
    const id = expect.any(String);
    expect(tests).toEqual({
      kind: "subagent",
      action: "invoke",
      title: "Subagent Invoked",
      status: "done",
      agents: [
        {
          id,
          role: "Subagent",
          typeName: "subagent",
          model: "mini",
          status: "done",
          details: [
            { label: "Instructions", text: "Look after the tests" },
            { label: "Answer", text: "They pass.", isResult: true },
          ],
        },
      ],
    });
    expect(docs.agents).toEqual([
      {
        id,
        role: "Subagent",
        typeName: "subagent",
        model: "mini",
        status: "failed",
        details: [
          { label: "Instructions", text: "Look after the docs" },
          { label: "Error", text: "The model is overloaded." },
        ],
      },
    ]);
    const [first, second] = [tests.agents[0].id, docs.agents[0].id];
    expect(first).not.toBe(second);
    expect(wait.status).toBe("done");
    expect(wait.agents).toMatchObject([
      { id: first, status: "done", details: [] },
      { id: second, status: "failed", details: [] },
    ]);
    // Its commands and its answer are no part of what the agent itself does.
    const kinds = recorder.of("activity").map(({ item }) => item.kind);
    expect(new Set(kinds)).toEqual(new Set(["subagent"]));
    expect(recorder.draft()).toBe("Only the tests are done.");
  });

  it("can go on with more work, and keeps its first answer where it was", async () => {
    const { recorder } = await codex.complete(
      codex.adapter(),
      script(
        spawn("tests", { say: "One fails." }),
        { tool: "wait", names: ["tests"] },
        {
          tool: "sendInput",
          names: ["tests"],
          prompt: "Fix it",
          work: [{ say: "Fixed." }],
        },
        { tool: "wait", names: ["tests"] },
        { say: "All is well." },
      ),
    );
    const calls = callsIn(recorder);
    expect(calls.map(({ action }) => action)).toEqual([
      "invoke",
      "manage",
      "message",
      "manage",
    ]);
    const agents = calls.flatMap((call) => call.agents);
    expect(new Set(agents.map(({ id }) => id)).size).toBe(1);
    expect(agents.map(({ status }) => status)).toEqual(Array(4).fill("done"));
    expect(agents.map(resultsOf)).toEqual([["One fails."], [], ["Fixed."], []]);
    // The first answer never looks like one to the message.
    const answers = recorder
      .of("activity")
      .flatMap(({ item }) => (item.kind === "subagent" ? [item] : []))
      .filter(({ action }) => action === "message")
      .flatMap((call) => call.agents.flatMap(resultsOf));
    expect(new Set(answers)).toEqual(new Set(["Fixed."]));
  });

  it("tells its answer by itself when nobody waits for it", async () => {
    codex.next(script(spawn("tests", { say: "They pass." }), askTo("ls")));
    const { run, recorder } = start(codex.adapter(), codex);
    const { id } = await recorder.approval();
    await recorder.until(() => {
      const [{ agents }] = callsIn(recorder);
      return resultsOf(agents[0])[0];
    });
    await run.respond(id, { optionId: "allow" });
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "I ran it.",
    });
    const [{ agents }] = callsIn(recorder);
    expect(agents).toMatchObject([{ status: "done" }]);
    expect(agents.flatMap(resultsOf)).toEqual(["They pass."]);
  });

  it.each([
    ["answers", "completed", "interrupted"],
    ["is stopped", "canceled", "canceled"],
  ])(
    "ends with the process when Codex %s before it is done",
    async (how, status, end) => {
      codex.next(script(spawn("tests", ...unfinished), askTo("ls")));
      const { run, recorder } = start(codex.adapter(), codex);
      const { id } = await recorder.approval();
      await hasBegun(recorder);
      if (how === "answers") await run.respond(id, { optionId: "allow" });
      else await run.cancel();

      const result = await recorder.result();
      expect(result.status).toBe(status);
      expect(result.notice).toBe(
        how === "answers"
          ? "This was still running when Codex answered, and Porta cannot keep it running: 1 subagent"
          : undefined,
      );
      expect(callsIn(recorder)).toMatchObject([
        { status: "done", agents: [{ status: end }] },
      ]);
      expect(codex.running()).toEqual([]);
    },
  );
});

describe("a request of Codex", () => {
  it("is answered under its ID, for the session only when Codex offers that", async () => {
    codex.next(
      script(
        {
          ...askTo("npm test", {
            availableDecisions: ["accept", "acceptForSession"],
          }),
          yes: [],
        },
        askTo("npm publish", { availableDecisions: ["accept", "cancel"] }),
      ),
    );
    const { run, recorder } = start(codex.adapter(), codex);
    const first = await recorder.approval();
    expect(first.options.map(({ label }) => label)).toEqual([
      "Reject",
      "Approve Once",
      "Approve This Turn",
    ]);
    await run.respond(first.id, { optionId: first.options[2].id });

    const second = await recorder.until(
      () => recorder.of("approval")[1]?.request,
    );
    expect(second.options.map(({ label }) => label)).toEqual([
      "Reject",
      "Approve",
    ]);
    await run.respond(second.id, { optionId: second.options[0].id });

    expect((await recorder.result()).text).toBe("I did not run it.");
    expect(answers()).toEqual([
      { id: 0, result: { decision: "acceptForSession" } },
      { id: 1, result: { decision: "decline" } },
    ]);
  });

  const deletesNote = (server: string) => ({
    type: "mcpToolCall",
    server,
    tool: "delete_note",
    status: "completed",
  });
  const askToDeleteNote = {
    item: deletesNote("notes"),
    ask: {
      method: "mcpServer/elicitation/request",
      params: {
        serverName: "notes",
        mode: "form",
        message: "Allow notes to run delete_note?",
        _meta: { tool_name: "delete_note" },
      },
    },
  };

  it("keeps Auto for MCP calls in an otherwise manual session", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("First."));
    codex.edit(sessionId, {
      settings: {
        ...settings({ type: "readOnly", networkAccess: false }),
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
      },
    });
    const read = {
      ask: {
        method: "mcpServer/elicitation/request",
        params: {
          serverName: "notes",
          mode: "form",
          message: "Allow notes to run list_notes?",
          _meta: { tool_name: "list_notes" },
        },
      },
    };
    codex.next(script(read, read, { say: "Two lists." }));
    const { recorder } = start(adapter, codex, {
      nativeSessionId: sessionId,
      access: "auto",
    });
    await recorder.until(
      () => recorder.of("approval")[0] ?? recorder.of("finished")[0],
    );
    expect(recorder.of("approval")).toEqual([]);
    expect(answers()).toEqual([]); // Porta did not answer for the user.
    expect((await recorder.result()).text).toBe("Two lists.");
    expect(codex.sent("thread/settings/update").at(-1)?.params).toEqual({
      threadId: sessionId,
      approvalsReviewer: "user",
    });
  });

  it.each([
    [
      "a command",
      { ...askTo("rm -rf dist"), item: command("rm -rf dist"), yes: [] },
    ],
    ["a tool of an MCP server", askToDeleteNote],
  ])("holds %s until it is answered", async (_, step) => {
    codex.next(script(step, { say: "Done." }));
    const { run, recorder } = start(codex.adapter(), codex);
    const { id } = await recorder.approval();
    expect(stepsOf(recorder)).toEqual(["running", "waiting", "asks"]);
    await run.respond(id, { optionId: "allow" });
    await recorder.result();
    expect(stepsOf(recorder).slice(3)).toEqual(["running", "done"]);
  });

  it("holds only the call of a tool that it asks about", async () => {
    codex.next(
      script(
        { item: deletesNote("mail"), leaveRunning: true },
        { item: deletesNote("notes") },
        askToDeleteNote,
      ),
    );
    const { recorder } = start(codex.adapter(), codex);
    await recorder.approval();
    const latest = new Map(
      recorder.of("activity").map(({ id, item }) => [id, item.status]),
    );
    expect([...latest.values()]).toEqual(["running", "done", "waiting"]);
  });

  it("does not hold a command that only gets some input", async () => {
    const input = askTo("write_stdin yes", { kind: "writeStdin" });
    codex.next(script({ ...input, item: command("npm init") }));
    const { run, recorder } = start(codex.adapter(), codex);
    const { id } = await recorder.approval();
    await run.respond(id, { optionId: "allow" });
    await recorder.result();
    expect(stepsOf(recorder)).toEqual(["running", "asks", "done"]);
  });

  it("shows what would change in which files", async () => {
    codex.next(script(askToChangeFiles));
    const { run, recorder } = start(codex.adapter(), codex);
    const { id, kind, subject, detail } = await recorder.approval();
    expect({ kind, subject, detail }).toEqual({
      kind: "file_change",
      subject:
        "/work/porta/a.ts (new), /work/porta/b.ts (delete), /work/porta/c.ts → /home/dev/.bashrc",
      detail: [
        "/work/porta/a.ts (new)\n+ one",
        "/work/porta/b.ts (delete)\n- two",
        "/work/porta/c.ts → /home/dev/.bashrc\n@@-1 +1\n- three\n+ four",
      ].join("\n\n"),
    });
    const shown = recorder.of("activity").slice(-3);
    expect(shown.map(({ item }) => item.status)).toEqual([
      "waiting",
      "waiting",
      "waiting",
    ]);

    await run.respond(id, { optionId: "deny" });
    expect((await recorder.result()).text).toBe("I left them alone.");
    const last = recorder.of("activity").slice(-3);
    expect(last.map(({ item }) => item.status)).toEqual([
      "canceled",
      "canceled",
      "canceled",
    ]);
  });

  it("does not take the place of the steps when it cannot show all of it", async () => {
    const changes = ["a", "b", "c"].map((name) => ({
      path: `/work/porta/${name}.ts`,
      kind: { type: "add" },
      diff: "x\n".repeat(5_000),
    }));
    const item = { ...askToChangeFiles.item, changes };
    codex.next(script({ ...askToChangeFiles, item }));
    const { recorder } = start(codex.adapter(), codex);
    expect((await recorder.approval()).detail).toContain("Porta left out");
    expect(stepsOf(recorder)).toEqual([
      "running",
      "running",
      "running",
      "asks",
    ]);
  });

  it.each([
    ["is of a kind", { method: "item/tool/call", params: { tool: "x" } }],
    ["has a form", { method: "item/tool/requestUserInput", params: {} }],
  ])("is refused when it %s that Porta does not know", async (_, ask) => {
    const { result, recorder } = await codex.complete(
      codex.adapter(),
      script({ ...askTo(""), ask }),
    );
    expect(result.text).toBe("I did not run it.");
    expect(recorder.of("approval")).toEqual([]);
    expect(answers()).toMatchObject([{ id: 0, error: { code: -32601 } }]);
  });
});

describe("a run from before a restart", () => {
  it("is reported from the history, with what Codex did", async () => {
    const before = codex.adapter();
    const { sessionId, turnId, promptId } = await codex.complete(
      before,
      script({ item: command("npm test") }, { say: "They pass." }),
    );
    await codex.complete(before, reply("Later."), {
      nativeSessionId: sessionId,
    });
    await before.close();

    const { recorder } = recover(codex.adapter(), {
      nativeSessionId: sessionId,
      promptId,
    });
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "They pass.",
    });
    expect(recorder.of("accepted")).toEqual([
      { type: "accepted", nativeTurnId: turnId },
    ]);
    expect(recorder.of("activity")[0].item).toMatchObject({
      kind: "command",
      command: "npm test",
      status: "done",
    });
    expect(codex.prompts()).toHaveLength(2);
  });

  it("is found behind all the turns that came later", async () => {
    const adapter = codex.adapter();
    const { sessionId, promptId } = await codex.complete(
      adapter,
      reply("Done."),
    );
    codex.edit(sessionId, ({ turns }) => ({
      turns: [...turns, ...laterTurns(230)],
    }));
    const { recorder } = recover(adapter, {
      nativeSessionId: sessionId,
      promptId,
    });
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Done.",
    });
  });

  it("can be sent again when Codex never got it", async () => {
    const before = codex.adapter();
    onNext("turn/start", (send) => {
      void before.close();
      return send();
    });
    const { recorder: lost, request } = start(before, codex);
    expect((await lost.result()).status).toBe("interrupted");

    const [{ nativeSessionId }] = lost.of("session");
    const { recorder } = recover(codex.adapter(), {
      nativeSessionId,
      promptId: request.promptId,
    });
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "",
      error: {
        code: "server_stopped",
        message: "Codex did not get this message. You can send it again.",
      },
    });
  });

  it("can also be sent again with a Codex that has no queues yet", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("Done."));
    codex.forget("thread/queue/", "thread/goal/");
    const { recorder } = recover(codex.adapter(), {
      nativeSessionId: sessionId,
      promptId: "never-sent",
    });
    expect((await recorder.result()).error?.message).toContain(
      "You can send it again.",
    );
    const { result } = await codex.complete(adapter, reply("Again."), {
      nativeSessionId: sessionId,
    });
    expect(result.text).toBe("Again.");
  });

  it("shows its subagents as they were shown before", async () => {
    const before = codex.adapter();
    const { recorder: live, ...run } = await codex.complete(
      before,
      script(
        spawn("tests", { say: "One fails." }),
        { tool: "wait", names: ["tests"] },
        { tool: "sendInput", names: ["tests"], work: [{ say: "Fixed." }] },
        { tool: "wait", names: ["tests"] },
        { say: "All is well." },
      ),
    );
    await before.close();
    const { recorder } = recover(codex.adapter(), {
      nativeSessionId: run.sessionId,
      promptId: run.promptId,
    });
    expect(await recorder.result()).toEqual(run.result);
    expect(callsIn(recorder)).toEqual(callsIn(live));
  });

  it("does not reuse the first child answer for an unanswered continuation", async () => {
    const before = codex.adapter();
    const { sessionId, promptId } = await codex.complete(
      before,
      script(
        spawn("tests", { say: "One." }),
        { tool: "wait", names: ["tests"] },
        { tool: "sendInput", names: ["tests"] },
        { say: "Parent." },
      ),
    );
    await before.close();
    const { recorder } = recover(codex.adapter(), {
      nativeSessionId: sessionId,
      promptId,
    });
    await recorder.result();
    const [spawned, , next] = callsIn(recorder);
    expect(resultsOf(spawned.agents[0])).toEqual(["One."]);
    expect(resultsOf(next.agents[0])).toEqual([]);
  });

  it("can recover the next child turn when the parent did not wait for it", async () => {
    const before = codex.adapter();
    codex.next(
      script(
        spawn("tests", { say: "First." }),
        { tool: "wait", names: ["tests"] },
        { tool: "sendInput", names: ["tests"], work: [{ say: "Second." }] },
        askTo("ls"),
      ),
    );
    const { run, recorder: live, request } = start(before, codex);
    const { id } = await live.approval();
    await live.until(() => resultsOf(callsIn(live)[2].agents[0])[0]);
    await run.respond(id, { optionId: "allow" });
    await live.result();
    await before.close();
    const { recorder } = recover(codex.adapter(), {
      nativeSessionId: live.of("session")[0].nativeSessionId,
      promptId: request.promptId,
    });
    await recorder.result();
    const [spawned, , next] = callsIn(recorder);
    expect(resultsOf(spawned.agents[0])).toEqual(["First."]);
    expect(resultsOf(next.agents[0])).toEqual(["Second."]);
  });

  it("matches the spawn, not another client's turn in the same second", async () => {
    const before = codex.adapter();
    codex.next(script(spawn("tests", { say: "Original." }), askTo("ls")));
    const { run, recorder: live, request } = start(before, codex);
    const { id } = await live.approval();
    await live.until(() => resultsOf(callsIn(live)[0].agents[0])[0]);
    await run.respond(id, { optionId: "allow" });
    await live.result();
    await before.close();
    const nativeSessionId = live.of("session")[0].nativeSessionId;
    const childId = callsIn(live)[0].agents[0].id!;
    let ended = 0;
    codex.edit(nativeSessionId, ({ turns }) => {
      ended = (turns.at(-1) as { completedAt: number }).completedAt;
      return {};
    });
    codex.edit(childId, ({ turns }) => ({
      turns: [
        ...turns,
        {
          ...turns[0],
          id: "another",
          startedAt: ended,
          completedAt: ended,
          items: [
            {
              type: "agentMessage",
              id: "later",
              text: "Other.",
              phase: "final_answer",
            },
          ],
        },
      ],
    }));
    const { recorder } = recover(codex.adapter(), {
      nativeSessionId,
      promptId: request.promptId,
    });
    await recorder.result();
    expect(resultsOf(callsIn(recorder)[0].agents[0])).toEqual(["Original."]);
  });

  it("is not offered again when Codex had it", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("Done."));
    // The user can have taken the turn back in another client.
    const { recorder } = recover(adapter, {
      nativeSessionId: sessionId,
      nativeTurnId: "taken-back",
      promptId: "unknown",
    });
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "",
    });
  });

  it("starts nothing any more when Porta stops at once", async () => {
    const before = codex.adapter();
    const { sessionId, promptId } = await codex.complete(
      before,
      reply("Done."),
    );
    await before.close();
    const after = codex.adapter();
    const { recorder } = recover(after, {
      nativeSessionId: sessionId,
      promptId,
    });
    await after.close();
    expect((await recorder.result()).status).toBe("interrupted");
    expect(codex.started()).toHaveLength(1);
  });

  it("is found in a session that an older Codex made", async () => {
    const adapter = codex.adapter();
    const { sessionId, promptId } = await codex.complete(
      adapter,
      reply("Done."),
    );
    codex.edit(sessionId, { legacy: true });
    const { recorder } = recover(adapter, {
      nativeSessionId: sessionId,
      promptId,
    });
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Done.",
    });
  });

  it("is interrupted when Codex ended with Porta", async () => {
    codex.next({ kind: "hang", partial: "Half an ans" });
    const before = codex.adapter();
    const { recorder: lost, request } = start(before, codex);
    await lost.until(() => lost.draft() === "Half an ans" || undefined);
    await before.close();
    expect(await lost.result()).toMatchObject({
      status: "interrupted",
      text: "Half an ans",
      error: { code: "server_stopped" },
    });

    const { run, recorder } = recover(codex.adapter(), {
      nativeSessionId: lost.of("session")[0].nativeSessionId,
      promptId: request.promptId,
    });
    expect((await recorder.result()).status).toBe("interrupted");
    await expect(run.respond("any", { optionId: "allow" })).rejects.toThrow(
      "This request is no longer open.",
    );
    expect(codex.prompts()).toHaveLength(1);
  });
});

// Codex serves its shared server on a Unix socket.
describe.skipIf(process.platform === "win32")("the shared server", () => {
  /** Opens a new session in the desktop client. */
  async function desktopSession() {
    const desktop = await codex.client({ shared: true });
    const { thread } = await desktop.connection.request<OpenedThread>(
      "thread/start",
      {
        cwd: codex.cwd,
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
      },
    );
    const prompt = (text: string) =>
      desktop.connection.request("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text }],
      });
    /** Before that, Codex does not say that it is busy. */
    const turnHasBegun = () =>
      until(async () => {
        const { thread: now } = await desktop.connection.request<OpenedThread>(
          "thread/read",
          { threadId: thread.id },
        );
        expect(now.status.type).toBe("active");
      });
    return { ...desktop, sessionId: thread.id, prompt, turnHasBegun };
  }

  it("continues a session under the eyes of the desktop client", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    const { result } = await codex.complete(
      codex.adapter(),
      reply("From the phone."),
      {
        nativeSessionId: desktop.sessionId,
      },
    );
    expect(result.text).toBe("From the phone.");
    await until(() =>
      expect(desktop.received).toContainEqual(
        expect.objectContaining({ method: "turn/completed" }),
      ),
    );
    // The user may have chosen another model in the desktop client meanwhile.
    const [{ params }] = codex.sent("thread/settings/update");
    expect(params).not.toHaveProperty("model");
    expect(codex.started()).toHaveLength(1);
  });

  it("does not add a prompt to a turn that already runs", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    codex.next({ kind: "hang", partial: "Working" });
    await desktop.prompt("A long task");
    await until(() =>
      expect(desktop.received).toContainEqual(
        expect.objectContaining({ method: "turn/started" }),
      ),
    );

    const { recorder } = start(codex.adapter(), codex, {
      nativeSessionId: desktop.sessionId,
    });
    expect((await recorder.result()).error).toEqual({
      code: "session_busy",
      message: "Codex is still working in this session.",
    });
    expect(codex.prompts()).toEqual(["A long task"]);
  });

  it("does not take a turn of another client for its own", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    codex.next(
      script({ item: command("rm -r build") }, { say: "The build is gone." }),
    );
    // Codex only says that it is busy once a turn has really begun.
    onNext("turn/start", async (send) => {
      await desktop.prompt("Clean up");
      return send();
    });
    const { recorder } = start(codex.adapter(), codex, {
      nativeSessionId: desktop.sessionId,
    });
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "",
      error: {
        code: "unfinished",
        message:
          "Another Codex client started a turn in this session at the same moment, and Codex added this message to that turn. It has the access rights of the other client. Check in Codex what it did before you ask again.",
      },
    });
    expect(recorder.events.map(({ type }) => type)).toEqual([
      "session",
      "finished",
    ]);
  });

  it("never stops a turn of another client", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    codex.next(script({ say: "All cleaned up." }));
    const canceled: Promise<void>[] = [];
    onNext("turn/start", async (send) => {
      await desktop.prompt("Clean up");
      canceled.push(run.cancel());
      return send();
    });
    const { run, recorder } = start(codex.adapter(), codex, {
      nativeSessionId: desktop.sessionId,
    });
    expect((await recorder.result()).error?.code).toBe("unfinished");
    await Promise.all(canceled);
    await until(() =>
      expect(desktop.received).toContainEqual({
        method: "turn/completed",
        params: expect.objectContaining({
          turn: expect.objectContaining({ status: "completed" }),
        }),
      }),
    );
    expect(codex.sent("turn/interrupt")).toEqual([]);
  });

  it("lets go of a session, also for the next run that follows at once", async () => {
    await codex.serve();
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("One."));
    // The server is still closing the session now.
    const next = await codex.complete(adapter, reply("Two."), {
      nativeSessionId: sessionId,
    });
    expect(next.result.text).toBe("Two.");

    const other = await codex.client();
    await until(() =>
      other.connection.request("thread/resume", { threadId: sessionId }),
    );
  });

  it("leaves the user's own settings to whatever follows, also while the turn runs", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    const look = () =>
      desktop.connection.request<OpenedThread>("thread/resume", {
        threadId: desktop.sessionId,
      });
    const before = await look();
    codex.next(script(askTo("npm test")));
    const { run, recorder } = start(codex.adapter(), codex, {
      nativeSessionId: desktop.sessionId,
      access: "edit",
      model: "another-model",
    });
    const { id, options } = await recorder.approval();
    expect(options.map(({ label }) => label)).toEqual(["Reject", "Approve"]);
    const { approvalPolicy, approvalsReviewer, model, sandbox } = before;
    const usersOwn = { approvalPolicy, approvalsReviewer, model, sandbox };
    expect(await look()).toMatchObject(usersOwn);

    await desktop.connection.request("thread/settings/update", {
      threadId: desktop.sessionId,
      model: "the-users-new-model",
    });
    await run.respond(id, { optionId: "allow" });
    expect((await recorder.result()).text).toBe("I ran it.");
    expect(await look()).toMatchObject({
      ...usersOwn,
      model: "the-users-new-model",
    });
  });

  it.each(["cancel", "disconnect"])(
    "returns to manual review on %s without reverting a later model choice",
    async (how) => {
      await codex.serve();
      const { connection, sessionId: threadId } = await desktopSession();
      const look = () =>
        connection.request<OpenedThread>("thread/resume", { threadId });
      const before = await look();
      const adapter = codex.adapter();
      codex.next({ kind: "hang", partial: "Thinking" });
      const { run, recorder } = start(adapter, codex, {
        nativeSessionId: threadId,
        access: "auto",
        model: "on-the-phone",
      });
      await recorder.until(() => recorder.draft() || undefined);
      expect(await look()).toMatchObject({
        approvalsReviewer: "auto_review",
        approvalPolicy: before.approvalPolicy,
        sandbox: before.sandbox,
        model: before.model,
      });
      await connection.request("thread/settings/update", {
        threadId,
        model: "new-on-desktop",
      });
      if (how === "cancel") await run.cancel();
      else await adapter.close();
      await recorder.result();
      expect(await look()).toMatchObject({
        approvalsReviewer: "user",
        model: "new-on-desktop",
      });
    },
  );

  it("does not turn on Auto for a manual turn that outlives Porta", async () => {
    await codex.serve();
    const { connection, sessionId: threadId } = await desktopSession();
    await connection.request("thread/settings/update", {
      threadId,
      approvalsReviewer: "auto_review",
    });
    const adapter = codex.adapter();
    codex.next({ kind: "hang", partial: "Thinking" });
    const { recorder } = start(adapter, codex, {
      nativeSessionId: threadId,
      access: "ask",
    });
    await recorder.until(() => recorder.draft() || undefined);
    await adapter.close();
    const resumed = await connection.request<OpenedThread>("thread/resume", {
      threadId,
    });
    expect(resumed.approvalsReviewer).toBe("user");
  });

  it("goes on with a turn while Porta restarts, and repeats its request", async () => {
    await codex.serve();
    codex.next(script({ item: command("npm test") }, askToChangeFiles));
    const before = codex.adapter();
    const { recorder: lost, request } = start(before, codex);
    const approval = await lost.approval();
    await before.close();
    expect((await lost.result()).status).toBe("interrupted");

    const { run, recorder } = recover(codex.adapter(), {
      nativeSessionId: lost.of("session")[0].nativeSessionId,
      promptId: request.promptId,
    });
    // The thread shows the request all the time, so an answer can be this early.
    const allow = { optionId: "allow" };
    await expect(run.respond(approval.id, allow)).rejects.toThrow(
      "Try once more in a moment.",
    );
    expect(await recorder.approval()).toEqual(approval);
    expect(recorder.of("activity")[0].item).toMatchObject({
      command: "npm test",
    });
    await run.respond(approval.id, allow);
    await recorder.until(() =>
      recorder
        .of("activity")
        .find(
          ({ item }) => item.kind === "file_change" && item.status === "done",
        ),
    );
    await expect(run.respond(approval.id, allow)).rejects.toThrow(
      "This request is no longer open.",
    );
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "I changed them.",
    });
    // What the turn used before is not known any more.
    expect(recorder.of("usage").at(-1)?.usage.estimated).toBe(true);
    expect(codex.prompts()).toHaveLength(1);
  });

  it("stops a shared-server child even when its turn starts after the parent answers", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    codex.next(script(spawn("tests", ...unfinished), { say: "All done." }));
    const { recorder } = start(codex.adapter(), codex, {
      access: "auto",
      nativeSessionId: desktop.sessionId,
    });
    expect((await recorder.result()).notice).toContain("1 subagent");
    const [child] = callsIn(recorder)[0].agents;
    // A child that refuses to stop must not use up the parent's grace
    // period before its previous approval reviewer has been restored.
    const sent = codex.sent();
    const restore = sent.findIndex(
      ({ method, params }) =>
        method === "thread/settings/update" &&
        params?.approvalsReviewer === "user",
    );
    expect(restore).toBeGreaterThanOrEqual(0);
    expect(restore).toBeLessThan(
      sent.findIndex((m) => m.method === "turn/interrupt"),
    );
    await until(() =>
      expect(desktop.received).toContainEqual({
        method: "turn/completed",
        params: {
          threadId: child.id,
          turn: expect.objectContaining({ status: "interrupted" }),
        },
      }),
    );
  });

  it("stops a continuation before the next child turn is announced", async () => {
    await codex.serve();
    const desktop = await codex.client({ shared: true });
    codex.next(
      script(
        spawn("tests", { say: "First." }),
        { tool: "wait", names: ["tests"] },
        { tool: "sendInput", names: ["tests"], work: unfinished },
        { say: "Parent done." },
      ),
    );
    const { recorder } = start(codex.adapter(), codex);
    const result = await recorder.result();
    expect(result.notice).toContain("1 subagent");
    const [spawned, , message] = callsIn(recorder);
    expect(resultsOf(spawned.agents[0])).toEqual(["First."]);
    expect(resultsOf(message.agents[0])).toEqual([]);
    await until(() =>
      expect(desktop.received).toContainEqual({
        method: "turn/completed",
        params: {
          threadId: spawned.agents[0].id,
          turn: expect.objectContaining({ status: "interrupted" }),
        },
      }),
    );
  });

  it("issues child interrupts without waiting for the reviewer response", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    await desktop.connection.request("thread/settings/update", {
      threadId: desktop.sessionId,
      approvalsReviewer: "auto_review",
    });
    codex.next(script(spawn("tests", ...unfinished), askTo("ls")));
    const { run, recorder } = start(codex.adapter(), codex, {
      access: "ask",
      nativeSessionId: desktop.sessionId,
    });
    const { id } = await recorder.approval();
    await hasBegun(recorder);
    let restoring = false;
    let release!: () => void;
    const interrupted = new Promise<void>((done) => (release = done));
    onNext("thread/settings/update", async (send) => {
      restoring = true;
      const result = await send();
      await interrupted;
      return result;
    });
    try {
      await run.respond(id, { optionId: "allow" });
      await until(() =>
        expect(codex.sent("turn/interrupt")).not.toHaveLength(0),
      );
      expect(restoring).toBe(true);
    } finally {
      release();
    }
    expect((await recorder.result()).status).toBe("completed");
  });

  it.each(["answers", "is stopped"])(
    "leaves no subagent behind when Codex %s",
    async (how) => {
      await codex.serve();
      const desktop = await codex.client({ shared: true });
      codex.next(script(spawn("tests", ...unfinished), askTo("ls")));
      const { run, recorder } = start(codex.adapter(), codex);
      const { id } = await recorder.approval();
      await hasBegun(recorder);
      if (how === "answers") await run.respond(id, { optionId: "allow" });
      else await run.cancel();

      const { notice } = await recorder.result();
      if (how === "answers") expect(notice).toContain("1 subagent");
      // The server goes on without Porta, so nobody has seen the end.
      const [{ agents }] = callsIn(recorder);
      expect(agents[0].status).toBeUndefined();
      await until(() =>
        expect(desktop.received).toContainEqual({
          method: "turn/completed",
          params: {
            threadId: agents[0].id,
            turn: expect.objectContaining({ status: "interrupted" }),
          },
        }),
      );
    },
  );

  it("goes on with subagents while Porta restarts, and tells what became of them", async () => {
    await codex.serve();
    const desktop = await codex.client({ shared: true });
    const goOn = (name: string) =>
      desktop.connection.request(`test/${name}`, {}).catch(() => {});
    const work = (name: string) => [
      { item: command("ls") },
      { say: `The ${name} are fine.`, pauseUntil: `test/${name}` },
    ];
    codex.next(
      script(
        spawn("tests", ...work("tests")),
        spawn("docs", ...work("docs")),
        askTo("ls"),
      ),
    );
    const before = codex.adapter();
    const { recorder: lost, request } = start(before, codex);
    const { id } = await lost.approval();
    await lost.until(() => lost.of("usage")[1]);
    await before.close();
    expect(codex.sent("turn/interrupt")).toEqual([]);
    void goOn("tests");
    await until(() =>
      expect(desktop.received).toContainEqual(
        expect.objectContaining({ method: "turn/completed" }),
      ),
    );

    const { run, recorder } = recover(codex.adapter(), {
      nativeSessionId: lost.of("session")[0].nativeSessionId,
      promptId: request.promptId,
    });
    await recorder.approval();
    const stateOf = () =>
      callsIn(recorder).flatMap(({ agents }) =>
        agents.map((agent) => [agent.status, ...resultsOf(agent)]),
      );
    const tests = ["done", "The tests are fine."];
    expect(stateOf()).toEqual([tests, ["running"]]);
    void goOn("docs");
    await until(() =>
      expect(stateOf()).toEqual([tests, ["done", "The docs are fine."]]),
    );
    await run.respond(id, { optionId: "allow" });
    expect((await recorder.result()).text).toBe("I ran it.");
  });

  it("recovers a child report when both turns ended offline without a wait", async () => {
    await codex.serve();
    const desktop = await codex.client({ shared: true });
    codex.next(
      script(
        spawn(
          "tests",
          { item: command("ls") },
          { say: "All passed.", pauseUntil: "test/child" },
        ),
        { say: "Parent done.", pauseUntil: "test/parent" },
      ),
    );
    const before = codex.adapter();
    const { recorder: lost, request } = start(before, codex);
    await lost.until(() => lost.draft() || undefined);
    await hasBegun(lost);
    await before.close();
    for (const name of ["child", "parent"]) {
      await desktop.connection.request("test/" + name, {}).catch(() => {});
      if (name === "child")
        await until(() =>
          expect(desktop.received).toContainEqual(
            expect.objectContaining({ method: "turn/completed" }),
          ),
        );
    }
    const nativeSessionId = lost.of("session")[0].nativeSessionId;
    await until(async () => {
      const { thread } = await desktop.connection.request<OpenedThread>(
        "thread/read",
        { threadId: nativeSessionId },
      );
      expect(thread.status.type).not.toBe("active");
    });
    const { recorder } = recover(codex.adapter(), {
      nativeSessionId,
      promptId: request.promptId,
    });
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Parent done.",
    });
    expect(resultsOf(callsIn(recorder)[0].agents[0])).toEqual(["All passed."]);
    expect(codex.sent("turn/interrupt")).toEqual([]);
  });

  it("finds a new session whose first prompt was not confirmed", async () => {
    await codex.serve();
    codex.next(reply("Done."));
    onNext("turn/start", loseAnswer);
    const { recorder: lost, request } = start(codex.adapter(), codex);
    expect((await lost.result()).status).toBe("interrupted");
    // Codex forgets the session unless it has got the prompt.
    const [session] = lost.of("session");
    expect(session).toMatchObject({ provisional: true });
    expect(lost.of("accepted")).toEqual([]);

    const { nativeSessionId } = session;
    const adapter = codex.adapter();
    await until(async () => {
      const history = await adapter.readSession(nativeSessionId, { limit: 1 });
      expect(history?.turns[0]?.answer).toBe("Done.");
    });
    const { recorder } = recover(adapter, {
      nativeSessionId,
      promptId: request.promptId,
    });
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Done.",
    });
    expect(recorder.of("session")).toEqual([
      { type: "session", nativeSessionId },
    ]);
    expect(codex.prompts()).toHaveLength(1);
  });

  it("says that a prompt can be sent again while its session is still open", async () => {
    await codex.serve();
    onNext("turn/start", (_, from) => {
      void from.close();
      throw new Error("The connection was lost.");
    });
    const { recorder: lost, request } = start(codex.adapter(), codex);
    await lost.result();
    const { recorder } = recover(codex.adapter(), {
      nativeSessionId: lost.of("session")[0].nativeSessionId,
      promptId: request.promptId,
    });
    expect((await recorder.result()).error?.message).toBe(
      "Codex did not get this message. You can send it again.",
    );
  });

  it("does not take the next turn for its own while the prompt still waits", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    codex.next(script({ say: "Something long.", pauseUntil: "test/goOn" }));
    await desktop.prompt("A long task");
    await desktop.connection.request("thread/queue/add", {
      threadId: desktop.sessionId,
      input: [{ type: "text", text: "Something else" }],
      clientUserMessageId: "the-user's",
    });
    const before = codex.adapter();
    const { request } = start(before, codex, {
      nativeSessionId: desktop.sessionId,
      prompt: "From the phone",
    });
    await until(() => expect(codex.queue(desktop.sessionId)).toHaveLength(2));
    // Codex shortens the session, so it does not show the message of this turn.
    codex.next({ ...script({ say: "Private." }), prepareUntil: "test/goOn" });
    desktop.connection.request("test/goOn", {}).catch(() => {});
    await until(() =>
      expect(codex.queue(desktop.sessionId)).toEqual(["From the phone"]),
    );
    await desktop.turnHasBegun();
    await before.close();

    const { recorder } = recover(
      codex.adapter({ timing: { lookMs: 10, quietMs: 150 } }),
      { nativeSessionId: desktop.sessionId, promptId: request.promptId },
    );
    await recorder.until(() => recorder.of("hint")[0]);
    codex.next(reply("For the phone."));
    desktop.connection.request("test/goOn", {}).catch(() => {});
    expect((await recorder.result()).text).toBe("For the phone.");
  });

  describe("with a turn that has only just begun", () => {
    async function restartEarly(text: string) {
      await codex.serve();
      const desktop = await desktopSession();
      // A long session is summarized first, and the prompt is not there yet.
      codex.next({
        ...script({ say: text }),
        prepareUntil: "thread/resume",
      });
      return desktop;
    }

    it("waits until it is clear that the turn is its own", async () => {
      const desktop = await restartEarly("Done.");
      const before = codex.adapter();
      const { recorder: lost, request } = start(before, codex, {
        nativeSessionId: desktop.sessionId,
      });
      await desktop.turnHasBegun();
      await before.close();
      expect(lost.of("accepted")).toEqual([]);

      const { recorder } = recover(codex.adapter(), {
        nativeSessionId: desktop.sessionId,
        promptId: request.promptId,
      });
      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "Done.",
      });
      expect(recorder.of("accepted")).toHaveLength(1);
    });

    it("leaves a turn alone that is not its own", async () => {
      const desktop = await restartEarly("Private.");
      await desktop.prompt("Something else");
      await desktop.turnHasBegun();
      const { run, recorder } = recover(codex.adapter(), {
        nativeSessionId: desktop.sessionId,
        promptId: "unknown",
      });
      await run.cancel();
      expect(await recorder.result()).toMatchObject({
        status: "interrupted",
        text: "",
        error: { code: "server_stopped" },
      });
      expect(recorder.of("draft")).toEqual([]);
      expect(codex.sent("turn/interrupt")).toEqual([]);
    });
  });

  it("goes on with a turn although Porta stops while it joins it again", async () => {
    await codex.serve();
    codex.next({ kind: "hang", partial: "Working" });
    const before = codex.adapter();
    const { recorder: lost, request } = start(before, codex);
    await lost.until(() => lost.draft() || undefined);
    await before.close();

    const after = codex.adapter();
    const { recorder } = recover(after, {
      nativeSessionId: lost.of("session")[0].nativeSessionId,
      promptId: request.promptId,
    });
    await after.close();
    expect((await recorder.result()).status).toBe("interrupted");
    expect(codex.sent("turn/interrupt")).toEqual([]);
  });

  it("gives the whole text of a message that Porta missed the start of", async () => {
    await codex.serve();
    const text = "This message goes on while Porta is away.";
    codex.next(script({ say: text, pauseUntil: "thread/resume" }));
    const before = codex.adapter();
    const { recorder: lost } = start(before, codex);
    await lost.until(() => lost.draft() || undefined);
    await before.close();

    const { recorder } = recover(codex.adapter(), {
      nativeSessionId: lost.of("session")[0].nativeSessionId,
      nativeTurnId: lost.of("accepted")[0].nativeTurnId,
      promptId: "unknown",
    });
    expect(await recorder.result()).toEqual({ status: "completed", text });
    // Never only the end of it.
    expect(recorder.of("draft")).toEqual([{ type: "draft", offset: 0, text }]);
  });

  it("asks for the subagents of this session, not for those of others", async () => {
    await codex.serve();
    codex.next(
      script({ spawn: [askTo("touch ours")] }, { say: "Our child is done." }),
    );
    const before = codex.adapter();
    const { recorder: lost, request } = start(before, codex);
    const approval = await lost.approval();
    await before.close();

    const { run, recorder } = recover(codex.adapter(), {
      nativeSessionId: lost.of("session")[0].nativeSessionId,
      promptId: request.promptId,
    });
    expect(await recorder.approval()).toEqual(approval);

    const desktop = await desktopSession();
    codex.next(script({ spawn: [askTo("touch theirs")] }));
    await desktop.prompt("Something else");
    await until(() =>
      expect(desktop.received).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({ command: "touch theirs" }),
        }),
      ),
    );
    // Porta got that request too, before anything that follows its own answer.
    await run.respond(approval.id, { optionId: "allow" });
    expect((await recorder.result()).text).toBe("Our child is done.");
    expect(recorder.of("approval")).toHaveLength(1);
    expect(answers()).toEqual([{ id: 0, result: { decision: "accept" } }]);
  });

  it("counts the tokens of its own subagents, not of those of others", async () => {
    await codex.serve();
    codex.next(script({ spawn: [askTo("touch ours")] }, { say: "Done." }));
    const { run, recorder } = start(codex.adapter(), codex);
    const { id } = await recorder.approval();

    const desktop = await desktopSession();
    const more = [{ item: command("pwd") }, { item: command("id") }];
    const work = [{ item: command("ls") }, { spawn: more }];
    codex.next(script({ spawn: work }, { say: "Theirs is done." }));
    const lookedUp = codex.sent("thread/read").length;
    await desktop.prompt("Something else");
    await until(() =>
      expect(desktop.received).toContainEqual(
        expect.objectContaining({
          method: "turn/completed",
          params: expect.objectContaining({ threadId: desktop.sessionId }),
        }),
      ),
    );
    // Porta got the usage of those subagents too, before its own answer.
    await run.respond(id, { optionId: "allow" });
    await recorder.result();
    expect(recorder.of("usage").at(-1)?.usage).toEqual({
      inputTokens: 300,
      outputTokens: 30,
      totalTokens: 330,
    });
    // Two subagents and their session, however often they work.
    expect(codex.sent("thread/read")).toHaveLength(lookedUp + 3);
  });

  it("closes a request that the desktop client answered", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    codex.next(script({ ...askTo("npm test"), item: command("npm test") }));
    const { run, recorder } = start(codex.adapter(), codex, {
      nativeSessionId: desktop.sessionId,
    });
    const { id } = await recorder.approval();
    desktop.connection.respond(0, { decision: "accept" });

    const closed = await recorder.until(
      () => recorder.of("approval_closed")[0],
    );
    expect(closed.approvalId).toBe(id);
    await expect(run.respond(id, { optionId: "deny" })).rejects.toThrow(
      "no longer open",
    );
    expect((await recorder.result()).text).toBe("I ran it.");
    expect(stepsOf(recorder).slice(3)).toEqual(["running", "done"]);
  });

  it("leaves a request to the desktop client that Porta does not know", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    codex.next(
      script({ ...askTo(""), ask: { method: "item/tool/call", params: {} } }),
    );
    const { recorder } = start(codex.adapter(), codex, {
      nativeSessionId: desktop.sessionId,
    });
    await until(() =>
      expect(desktop.received).toContainEqual(
        expect.objectContaining({ method: "item/tool/call" }),
      ),
    );
    // Porta got the request at the same time and has had time to answer.
    await desktop.connection.request("thread/read", {
      threadId: desktop.sessionId,
    });
    desktop.connection.respond(0, { decision: "accept" });
    expect((await recorder.result()).text).toBe("I ran it.");
  });

  it("refuses such a request when no other client answers", async () => {
    await codex.serve();
    const { result } = await codex.complete(
      codex.adapter({ timing: { answerMs: 50 } }),
      script({ ...askTo(""), ask: { method: "item/tool/call", params: {} } }),
    );
    expect(result.text).toBe("I did not run it.");
  });

  it("reports a turn that was stopped in the desktop client", async () => {
    await codex.serve();
    const desktop = await desktopSession();
    codex.next({ kind: "hang", partial: "Working" });
    const { recorder } = start(codex.adapter(), codex, {
      nativeSessionId: desktop.sessionId,
    });
    await recorder.until(() => recorder.draft() === "Working" || undefined);
    await desktop.connection.request("turn/interrupt", {
      threadId: desktop.sessionId,
      turnId: recorder.of("accepted")[0].nativeTurnId,
    });
    expect(await recorder.result()).toEqual({
      status: "canceled",
      text: "Working",
      notice: "It was stopped in another Codex client.",
    });
  });

  it("says so when Codex does not confirm that it stopped", async () => {
    await codex.serve();
    codex.next(
      script({ ignoreInterrupt: true }, { write: "Working" }, { hang: true }),
    );
    const { run, recorder } = start(
      codex.adapter({ timing: { graceMs: 50 } }),
      codex,
    );
    await recorder.until(() => recorder.draft() === "Working" || undefined);
    await run.cancel();
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "Working",
      error: stopUnconfirmed("Codex"),
    });
  });

  it("is found through the link that Codex leaves in a folder with a long path", async () => {
    await codex.serve();
    const folder = join(codex.folder, "long".repeat(30));
    mkdirSync(folder);
    const controlSocket = join(folder, "s");
    symlinkSync(codex.controlSocket, controlSocket);
    const { result } = await codex.complete(
      codex.adapter({ controlSocket }),
      reply("Found."),
    );
    expect(result.text).toBe("Found.");
    expect(codex.started()).toHaveLength(1);
  });

  it("is not needed when only its socket file is left", async () => {
    (await codex.serve()).kill();
    await until(() => expect(codex.running()).toEqual([]));
    const { result } = await codex.complete(
      codex.adapter(),
      reply("On my own."),
    );
    expect(result.text).toBe("On my own.");
  });

  it("is not needed when it does not answer", async () => {
    const silent = createServer().listen(codex.controlSocket);
    try {
      const adapter = codex.adapter({ timing: { joinMs: 50 } });
      const { result } = await codex.complete(adapter, reply("On my own."));
      expect(result.text).toBe("On my own.");
    } finally {
      silent.close();
    }
  });
});

describe("the process for lookups", () => {
  it("is shared, ends when nobody asks, and starts again", async () => {
    const adapter = codex.adapter({ timing: { idleMs: 50 } });
    await Promise.all([
      adapter.status(),
      adapter.status(),
      adapter.listSessions({ limit: 5 }),
      adapter.listSessions({ limit: 5, text: "design" }),
    ]);
    expect(codex.started()).toHaveLength(1);

    await until(() => expect(codex.running()).toEqual([]));
    expect((await adapter.status()).state).toBe("ready");
    expect(codex.started()).toHaveLength(1);
    await adapter.listSessions({ limit: 5 });
    expect(codex.started()).toHaveLength(2);
  });

  it("is replaced after it died", async () => {
    const adapter = codex.adapter();
    await adapter.listSessions({ limit: 5 });
    process.kill(codex.started()[0].pid, "SIGKILL");
    await until(() => expect(codex.running()).toEqual([]));
    await until(() => adapter.listSessions({ limit: 5 }));
    expect(codex.started()).toHaveLength(2);
  });

  it("finds a session by the name that the user gave it", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("One."));
    await codex.complete(adapter, reply("Two."));
    const before = await adapter.readSession(sessionId, { limit: 1 });
    codex.edit(sessionId, { name: "Release plan" });

    const { sessions } = await adapter.listSessions({
      limit: 5,
      text: "release PLAN",
    });
    expect(
      sessions.map(({ nativeSessionId, title }) => [nativeSessionId, title]),
    ).toEqual([[sessionId, "Release plan"]]);
    const after = await adapter.readSession(sessionId, {
      limit: 1,
      unlessRevision: before?.revision,
    });
    expect(after?.session.title).toBe("Release plan");
  });

  it("finds what was said in one project only", async () => {
    const adapter = codex.adapter();
    const text = "We chose plain files.";
    const { sessionId } = await codex.complete(adapter, reply(text));
    const other = join(codex.folder, "other");
    mkdirSync(other);
    await codex.complete(adapter, reply(text), { cwd: other });

    const { sessions } = await adapter.listSessions({
      limit: 5,
      project: codex.cwd,
      text: "PLAIN files",
    });
    expect(sessions).toMatchObject([
      { nativeSessionId: sessionId, snippet: text },
    ]);
  });

  it("reads a session whose turns were all taken back", async () => {
    const adapter = codex.adapter();
    const { sessionId: nativeSessionId } = await codex.complete(
      adapter,
      reply("One."),
    );
    codex.edit(nativeSessionId, { turns: [] });
    const history = await adapter.readSession(nativeSessionId, { limit: 5 });
    expect(history).toMatchObject({
      session: { activity: "idle" },
      turns: [],
      truncated: false,
    });
    const next = await codex.complete(adapter, reply("Two."), {
      nativeSessionId,
    });
    expect(next.result).toEqual({ status: "completed", text: "Two." });
  });

  it("reads more turns than Codex returns at once", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("One."));
    const turns = laterTurns(120);
    codex.edit(sessionId, { turns });

    const all = await adapter.readSession(sessionId, { limit: 200 });
    expect(all?.turns.map(({ answer }) => answer)).toEqual(
      turns.map((_, index) => `Answer ${index}`),
    );
    expect(all?.truncated).toBe(false);
    const some = await adapter.readSession(sessionId, { limit: 110 });
    expect([some?.turns.length, some?.truncated]).toEqual([110, true]);
  });

  it("reads everything that the user wrote during one turn", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("One."));
    const said = (id: string, text: string) => ({
      type: "userMessage",
      id,
      clientId: null,
      content: [{ type: "text", text }],
    });
    const step = (id: string) => ({ ...command("npm test"), id });
    const turn = (id: string, status: string, items: object[]) => ({
      id,
      status,
      items,
      error: null,
      startedAt: 1_700_000_000,
      completedAt: 1_700_000_100,
    });
    const answer = {
      type: "agentMessage",
      id: "a1",
      text: "Fixed.",
      phase: "final_answer",
    };
    codex.edit(sessionId, {
      turns: [
        turn("t1", "completed", [
          said("u1", "Fix the bug"),
          step("s1"),
          said("u2", "Leave the tests alone"),
          answer,
        ]),
        turn("t2", "interrupted", [
          said("u3", "Fix them all"),
          ...Array.from({ length: 120 }, (_, index) => step(`s2-${index}`)),
        ]),
      ],
    });
    const history = await adapter.readSession(sessionId, { limit: 5 });
    expect(
      history?.turns.map(({ prompt, answer }) => [prompt, answer]),
    ).toEqual([
      ["Fix the bug\n\nLeave the tests alone", "Fixed."],
      ["Fix them all", ""],
    ]);
  });

  it("finds the pictures that the user picked in Codex itself", async () => {
    const adapter = codex.adapter();
    const { sessionId } = await codex.complete(adapter, reply("One."));
    const file = (name: string, savedAt: number) => {
      const path = join(codex.folder, `${name}.png`);
      writeFileSync(path, picture(name));
      utimesSync(path, savedAt, savedAt);
      return { type: "localImage", path };
    };
    const turn = {
      id: "t1",
      status: "completed",
      items: [
        {
          type: "userMessage",
          id: "u1",
          clientId: null,
          content: [
            // Clocks are not exact.
            file("screenshot", 1_700_000_002.9),
            file("another-screenshot-by-now", 1_700_000_003),
            { type: "localImage", path: join(codex.folder, "gone.png") },
            { type: "image", url: "https://example.com/a.png" },
            { type: "image", fileId: "file-1" },
            { type: "image", url: "data:image/gif;base64,AAAA" },
          ],
        },
        { type: "agentMessage", id: "a1", text: "I see.", phase: null },
      ],
      error: null,
      startedAt: 1_700_000_000,
      completedAt: 1_700_000_100,
    };
    codex.edit(sessionId, { turns: [turn] });
    const read = async (withImages: boolean) => {
      const options = { limit: 5, withImages };
      return (await adapter.readSession(sessionId, options))!.turns;
    };
    const data = picture("screenshot").toString("base64");
    expect(await read(true)).toMatchObject([
      {
        prompt: "",
        images: [
          { mimeType: "image/png", data },
          { mimeType: "image/gif", data: "AAAA" },
        ],
        missingImages: 4,
        answer: "I see.",
      },
    ]);
    expect(await read(false)).toMatchObject([{ missingImages: 6 }]);

    // The human can still show something while Codex is working.
    const [first] = turn.items;
    const later = (id: string, name: string, savedAt: number, at?: number) => ({
      ...first,
      id,
      content: [file(name, savedAt)],
      startedAtMs: at && at * 1000,
    });
    const shown = async (items: object[]) => {
      codex.edit(sessionId, { turns: [{ ...turn, items }] });
      const [{ images = [], missingImages }] = await read(true);
      expect(images.length + (missingImages ?? 0)).toBe(items.length);
      return images.map((image) => image.data);
    };
    const pictures = (...names: string[]) =>
      names.map((name) => picture(name).toString("base64"));
    expect(
      await shown([
        later("u1", "at-first", 1_699_999_999),
        later("u2", "while-it-worked", 1_700_000_050),
        later("u3", "changed-since-then", 1_700_000_103),
      ]),
    ).toEqual(pictures("at-first", "while-it-worked"));
    // It can also draw the same picture again, before the turn is over.
    expect(
      await shown([
        later("u1", "at-first", 1_699_999_999, 1_700_000_000),
        later("u2", "just-saved", 1_700_000_050, 1_700_000_050),
        later("u3", "drawn-again", 1_700_000_070, 1_700_000_060),
      ]),
    ).toEqual(pictures("at-first", "just-saved"));
  });

  it("tells a turn that another process still runs from one that was killed", async () => {
    const adapter = codex.adapter();
    codex.next({ kind: "hang", partial: "Working" });
    const { recorder } = start(adapter, codex);
    await recorder.until(() => recorder.draft() || undefined);
    const [{ pid }] = codex.started();
    const { nativeSessionId } = recorder.of("session")[0];
    const running = await adapter.readSession(nativeSessionId, { limit: 1 });
    expect(running?.session.activity).toBe("running");
    expect(running?.turns).toMatchObject([
      { status: "running", prompt: "Review the design" },
    ]);

    process.kill(pid, "SIGKILL");
    await recorder.result();
    // Codex does not note the end, so only the silence tells.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 600_000 });
    const later = await adapter.readSession(nativeSessionId, {
      limit: 1,
      unlessRevision: running?.revision,
    });
    expect(later?.session.activity).toBe("idle");
    expect(later?.turns[0].status).toBe("interrupted");
  });
});

it("ends a connection once, for the reason that came first", async () => {
  const onClose = vi.fn();
  const { command, env } = codex;
  const connection = await CodexConnection.start(command, env, 5_000, {
    onClose,
  });
  const reason = { code: "server_stopped" };
  const waiting = expect(connection.request("none", {})).rejects;
  await Promise.all([connection.close(), waiting.toMatchObject(reason)]);
  await until(() => expect(codex.running()).toEqual([]));
  expect(onClose.mock.calls).toMatchObject([[reason]]);
  await expect(connection.request("none", {})).rejects.toMatchObject(reason);
});

describe("the Codex command", () => {
  const nodeRuns = (code: string) => ({
    command: process.execPath,
    args: ["-e", code],
  });

  it.each([
    [
      "is missing",
      { command: "porta-test-no-such-command" },
      'Porta could not find "porta-test-no-such-command" on this machine. Install Codex, then try again.',
    ],
    [
      "is too old for an app server",
      nodeRuns(
        "console.error(`error: unexpected argument 'app-server'`); process.exit(2)",
      ),
      "Codex could not start its app server. Update Codex, then try again. error: unexpected argument 'app-server'",
    ],
    [
      "does not answer",
      {
        ...nodeRuns("setInterval(() => {}, 1000)"),
        timing: { startMs: 200 },
      },
      "Codex could not start its app server. Update Codex, then try again. It did not answer in time.",
    ],
  ])("%s", async (_, options, detail) => {
    const adapter = codex.adapter(options);
    expect(await adapter.status()).toEqual({ state: "unavailable", detail });
    const { recorder } = start(adapter, codex);
    expect(await recorder.result()).toEqual({
      status: "failed",
      text: "",
      error: { code: "agent_unavailable", message: detail },
    });
  });

  it("is not ready before somebody has signed in", async () => {
    codex.answerAccount({ account: null, requiresOpenaiAuth: true });
    const adapter = codex.adapter({ timing: { statusMs: 0 } });
    const [status, page] = await Promise.all([
      adapter.status(),
      adapter.listSessions({ limit: 1 }),
    ]);
    expect(status).toEqual({
      state: "unavailable",
      version: "0.177.4",
      detail:
        'Codex is not signed in. Run "codex login" in a terminal on its machine.',
    });
    expect(page.sessions).toEqual([]);
    codex.answerAccount({ account: { type: "chatgpt" } });
    await until(async () =>
      expect((await adapter.status()).state).toBe("ready"),
    );
  });

  it.each([
    [
      "the user has a provider that needs no account",
      { account: null, requiresOpenaiAuth: false },
    ],
    ["an older Codex cannot tell", undefined],
  ])("is ready when %s", async (_, answer) => {
    codex.answerAccount(answer);
    expect(await codex.adapter().status()).toEqual({
      state: "ready",
      version: "0.177.4",
    });
  });

  it("is too old when it does not know a method", async () => {
    const { connection } = await codex.client();
    await expect(
      connection.request("thread/of-the-future", {}),
    ).rejects.toThrow(
      "This version of Codex is too old for that. Update Codex, then try again.",
    );
  });

  it("does not get the variables of an agent that Porta runs in", async () => {
    const outer = {
      AI_AGENT: "1",
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "s1",
      CODEX_SANDBOX: "seatbelt",
      CODEX_THREAD_ID: "t1",
    };
    const env = { ...codex.env, ...outer, CODEX_HOME: "/home/dev/.codex" };
    await codex.adapter({ env }).status();
    const [{ env: names }] = codex.started();
    expect(names).toContain("CODEX_HOME");
    expect(names.filter((name) => name in outer)).toEqual([]);
  });
});
