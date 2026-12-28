/** Sessions that another Codex window has open. Codex answers there. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunRecorder } from "../../../testing/adapter-contract.js";
import { picture, upload } from "../../../testing/pictures.js";
import type { RecoverRequest, RunRequest } from "../../types.js";
import type { CodexAdapter } from "../adapter.js";
import { CodexConnection } from "../connection.js";
import type { QueuedPrompt } from "../protocol.js";
import {
  command,
  FakeCodex,
  recover,
  reply,
  script,
  start,
  until,
} from "./fake-codex.js";

const TIMING = { lookMs: 10, quietMs: 150 };
const { request } = CodexConnection.prototype;
const GO_ON = "test/goOn";
const ONLY_THERE = {
  code: "stop_unconfirmed",
  message:
    "Only the other Codex window can stop this. Look there whether Codex still works on it before you ask again.",
};
const NOT_RECEIVED = {
  status: "interrupted",
  text: "",
  error: {
    code: "server_stopped",
    message: "Codex did not get this message. You can send it again.",
  },
};

let codex: FakeCodex;
let adapter: CodexAdapter;
let sessionId: string;

beforeEach(async () => {
  codex = new FakeCodex();
  adapter = codex.adapter({ timing: TIMING });
  ({ sessionId } = await codex.complete(adapter, reply("One.")));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await codex.dispose();
});

const ask = (overrides: Partial<RunRequest> = {}) =>
  start(adapter, codex, { nativeSessionId: sessionId, ...overrides });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Until the human was told this. */
const told = (recorder: RunRecorder, text: string) =>
  recorder.until(() =>
    recorder.of("hint").find((hint) => hint.text.includes(text)),
  );

const answers = async () => {
  const history = await adapter.readSession(sessionId, { limit: 10 });
  return history!.turns.map(({ answer }) => answer);
};

/** Lets something happen right after a request, by default the next of its kind. */
function after(method: string, work: () => Promise<unknown>, count = 1): void {
  let left = count;
  vi.spyOn(CodexConnection.prototype, "request").mockImplementation(
    async function (this: CodexConnection, name: string, params: object) {
      const answer = await request.call(this, name, params);
      if (name === method && --left === 0) await work();
      return answer;
    } as typeof request,
  );
}

/** Lets something happen right before the next request of a kind. */
function justBefore(method: string, work: () => Promise<unknown>): void {
  let isDone = false;
  vi.spyOn(CodexConnection.prototype, "request").mockImplementation(
    async function (this: CodexConnection, name: string, params: object) {
      if (name === method && !isDone) {
        isDone = true;
        await work();
      }
      return request.call(this, name, params);
    } as typeof request,
  );
}

/** Until another window has taken a prompt out of the queue. */
const untilTaken = () => until(() => expect(codex.taken()).not.toEqual([]));

/** The Codex process that a run of Porta uses. */
const killOwnProcess = () =>
  process.kill(codex.started().at(-1)!.pid, "SIGKILL");

/** Puts a prompt into the queue of the session, as other clients do. */
async function addToQueue(text: string, clientUserMessageId: string) {
  const { connection } = await codex.client();
  await connection.request("thread/queue/add", {
    threadId: sessionId,
    input: [{ type: "text", text }],
    clientUserMessageId,
  });
}

/** A window whose Codex works until it gets `GO_ON`. */
async function busyWindow() {
  const window = await codex.window(sessionId);
  codex.next(script({ say: "Something long.", pauseUntil: GO_ON }));
  await window.ask("Take your time.");
  return window;
}

/** A window whose Codex shortens the session until it gets `GO_ON`. */
async function preparingWindow() {
  const window = await codex.window(sessionId);
  codex.next({ ...script({ say: "Something long." }), prepareUntil: GO_ON });
  await window.ask("Take your time.");
  await until(async () => expect(await answers()).toHaveLength(2));
  return window;
}

/** A window whose Codex rests, because its user has stopped it. */
async function stoppedWindow() {
  const window = await codex.window(sessionId);
  codex.next({ kind: "hang", partial: "Working" });
  await window.stop();
  return window;
}

describe("a prompt for a session that another window has open", () => {
  it("is answered there, and Porta reads along", async () => {
    const window = await codex.window(sessionId);
    codex.next(
      script(
        { item: command("npm test") },
        { say: "They all pass.", pauseUntil: GO_ON },
      ),
    );
    const { recorder, request } = ask({
      context: "Claude Code wrote it.",
      images: upload(picture("plan")),
    });
    await told(recorder, "answers there");
    await recorder.until(() => recorder.of("activity")[0]);
    window.send(GO_ON);
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "They all pass.",
    });
    expect(recorder.of("session")).toEqual([
      { type: "session", nativeSessionId: sessionId },
    ]);
    expect(recorder.of("activity").map(({ item }) => item)).toMatchObject([
      { kind: "command", command: "npm test", status: "done" },
    ]);
    expect(recorder.of("hint")).toHaveLength(1);

    // There is still only one session, with everything in it.
    const history = await adapter.readSession(sessionId, { limit: 10 });
    expect(history!.turns).toMatchObject([
      { answer: "One." },
      {
        id: recorder.of("accepted")[0].nativeTurnId,
        promptId: request.promptId,
        prompt: "Claude Code wrote it.\n\nReview the design",
        missingImages: 1,
        answer: "They all pass.",
      },
    ]);
    expect(codex.queue(sessionId)).toEqual([]);
    expect(codex.sent("turn/start")).toHaveLength(1);
  });

  it("does not report a handed-off answer as lost after a long gap between polls", async () => {
    const window = await codex.window(sessionId);
    codex.next(reply("Two."));
    after("thread/queue/add", async () => {
      await untilTaken();
      await until(async () =>
        expect(await answers()).toEqual(["One.", "Two."]),
      );
      await window.close();
      // The client completed more than one page before Porta looked again.
      codex.edit(sessionId, ({ turns }) => ({
        turns: [
          ...turns,
          ...Array.from({ length: 101 }, (_, i) => ({
            ...turns[0],
            id: `later-${i}`,
          })),
        ],
      }));
    });
    const { recorder } = ask();
    expect(await recorder.result()).toMatchObject({
      status: "completed",
      text: "Two.",
    });
    expect(codex.sent("turn/start")).toHaveLength(1);
  });

  it("waits for the work that Codex has there already", async () => {
    const window = await busyWindow();
    codex.next(reply("Two."));
    const { recorder } = ask();
    await told(
      recorder,
      "still busy in its other window, or waits there for your answer",
    );
    expect(codex.queue(sessionId)).toEqual(["Review the design"]);
    expect(recorder.of("accepted")).toEqual([]);

    window.send(GO_ON);
    expect((await recorder.result()).text).toBe("Two.");
    expect(await answers()).toEqual(["One.", "Something long.", "Two."]);
  });

  it("waits after a stop until the user goes on there", async () => {
    const window = await stoppedWindow();
    codex.next(reply("Gone on."));
    codex.next(reply("Two."));
    const { recorder } = ask();
    await told(recorder, "when you go on there");
    await sleep(4 * TIMING.quietMs);
    // The user of that window can see it there all the time.
    expect(codex.sent("thread/queue/delete")).toEqual([]);
    await window.ask("Go on.");
    expect((await recorder.result()).text).toBe("Two.");
    expect(await answers()).toEqual(["One.", "", "Gone on.", "Two."]);
  });

  it("is answered here, by the rules of Porta, once that window is closed", async () => {
    const window = await stoppedWindow();
    const { recorder } = ask({ access: "edit" });
    await told(recorder, "or when you close that window");
    codex.next(reply("Two."));
    await window.close();

    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Two.",
    });
    expect(recorder.of("hint").at(-1)).toEqual({ type: "hint", text: "" });
    expect(codex.queue(sessionId)).toEqual([]);
    expect(codex.sent("turn/start").at(-1)!.params).toMatchObject({
      threadId: sessionId,
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "workspaceWrite", networkAccess: false },
    });
  });

  it("is answered here when that window is too old to take it", async () => {
    codex.forget("thread/queue/");
    const window = await codex.window(sessionId);
    codex.forget();
    const { recorder } = ask();
    await told(recorder, "Close that window, and it goes on here");
    codex.next(reply("Two."));
    await window.close();
    expect((await recorder.result()).text).toBe("Two.");
  });

  it("cannot be passed on by a Codex that is too old itself", async () => {
    codex.forget("thread/queue/");
    await codex.window(sessionId);
    const { recorder } = ask();
    expect(await recorder.result()).toMatchObject({
      status: "failed",
      error: { message: expect.stringContaining("Update Codex") },
    });
  });

  it("is not taken for lost while Codex shortens the session first", async () => {
    const window = await codex.window(sessionId);
    codex.next({ ...script({ say: "Two." }), prepareUntil: GO_ON });
    const { recorder } = ask();
    await untilTaken();
    // That can take longer than any turn is quiet otherwise.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 300_000 });
    await sleep(3 * TIMING.quietMs);
    expect(recorder.of("finished")).toEqual([]);
    expect(recorder.of("hint")).toHaveLength(1);
    window.send(GO_ON);
    expect((await recorder.result()).text).toBe("Two.");
  });

  it("fails with the reason that Codex has there", async () => {
    await codex.window(sessionId);
    codex.next({ kind: "fail", message: "The model is overloaded." });
    const { recorder } = ask();
    expect(await recorder.result()).toEqual({
      status: "failed",
      text: "",
      error: { code: "agent_error", message: "The model is overloaded." },
    });
  });

  it.each([
    ["a goal", { goal: { status: "active" } }],
    ["another message", undefined],
  ])("comes after what Codex has left there (%s)", async (_, changes) => {
    if (changes) codex.edit(sessionId, changes);
    else {
      await addToQueue("Earlier.", "earlier");
      codex.next(reply("Done before."));
    }
    // Nobody has it open. But Codex would go on with that in Porta's hands.
    const { recorder } = ask();
    await told(recorder, "Open the session in Codex");
    await sleep(2 * TIMING.quietMs);
    expect(codex.queue(sessionId).at(-1)).toBe("Review the design");
    expect(codex.sent("turn/start")).toHaveLength(1);

    codex.next(reply("Two."));
    await codex.window(sessionId);
    expect((await recorder.result()).text).toBe("Two.");
  });

  it("does not promise that a closed window helps when it does not", async () => {
    await stoppedWindow();
    await addToQueue("Earlier.", "earlier");
    const { recorder } = ask();
    await told(recorder, "Open the session in Codex");
    expect(recorder.of("hint")).toHaveLength(1);
  });

  it("is not over when only Porta's own Codex process has ended", async () => {
    const window = await busyWindow();
    const before = ask();
    await told(before.recorder, "still busy");
    killOwnProcess();
    expect(await before.recorder.result()).toMatchObject({
      status: "interrupted",
      error: { code: "connection_lost" },
    });

    // The hub looks it up as soon as it can.
    const { recorder } = recover(adapter, {
      nativeSessionId: sessionId,
      promptId: before.request.promptId,
    });
    codex.next(reply("Two."));
    window.send(GO_ON);
    expect((await recorder.result()).text).toBe("Two.");
  });

  it.each([
    [
      "is lost from sight when the session is archived",
      false,
      "connection_lost",
    ],
    ["is not taken for stopped then", true, "stop_unconfirmed"],
  ])("%s", async (_, isStopped, code) => {
    adapter = codex.adapter({ timing: { lookMs: 200, quietMs: 60_000 } });
    const window = await stoppedWindow();
    const { run, recorder } = ask();
    await told(recorder, "was stopped");
    await window.close();
    codex.edit(sessionId, { isArchived: true });
    if (isStopped) await run.cancel();
    expect(await recorder.result()).toMatchObject({
      status: "interrupted",
      error: { code },
    });
    // Whoever restores and opens the session still finds it there.
    expect(codex.queue(sessionId)).toEqual(["Review the design"]);
  });

  it("is read to its end when that window closes right after it", async () => {
    adapter = codex.adapter({ timing: { ...TIMING, quietMs: 0 } });
    const window = await codex.window(sessionId);
    codex.next(script({ say: "Two.", pauseUntil: GO_ON }));
    after("thread/items/list", async () => {
      window.send(GO_ON);
      await until(async () =>
        expect(await answers()).toEqual(["One.", "Two."]),
      );
      await window.close();
    });
    const { recorder } = ask();
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Two.",
    });
  });

  it("is read to its end when another turn follows at once", async () => {
    adapter = codex.adapter({ timing: { lookMs: 10, quietMs: 0 } });
    const window = await codex.window(sessionId);
    codex.next(script({ say: "Two.", pauseUntil: GO_ON }));
    codex.next({ kind: "hang", partial: "Working" });
    after("thread/items/list", async () => {
      window.send(GO_ON);
      await until(async () => expect((await answers()).at(-1)).toBe("Two."));
      await window.ask("And now this.");
    });
    const { recorder } = ask();
    expect(await recorder.result()).toEqual({
      status: "completed",
      text: "Two.",
    });
  });
});

describe("a prompt that nobody asked for", () => {
  const optionsOf = (recorder: RunRecorder) =>
    recorder.of("approval").at(-1)!.request.options;

  it.each(["ask", "auto"] as const)(
    "only goes to the other window with the human's permission (%s)",
    async (access) => {
      await codex.window(sessionId);
      const { run, recorder } = ask({ unasked: true, access });
      const { id, title } = await recorder.approval();
      expect(title).toBe("Let Codex answer in its other window?");
      expect(optionsOf(recorder).map(({ label }) => label)).toEqual([
        "Deny",
        "Allow Once",
        "Allow This Session",
      ]);
      await run.respond(id, { optionId: "deny" });
      expect(await recorder.result()).toEqual({
        status: "canceled",
        text: "",
        notice: "You did not let Codex answer in its other window.",
      });
      expect(codex.sent("thread/queue/add")).toEqual([]);
    },
  );

  it("needs that every time, unless it is allowed for the session", async () => {
    await codex.window(sessionId);
    for (const [optionLabel, answer] of [
      ["Allow Once", "Two."],
      ["Allow This Session", "Three."],
    ]) {
      codex.next(reply(answer));
      const { run, recorder } = ask({ unasked: true });
      const { id } = await recorder.approval();
      const option = optionsOf(recorder).find((o) => o.label === optionLabel)!;
      await run.respond(id, { optionId: option.id });
      expect((await recorder.result()).text).toBe(answer);
    }
    codex.next(reply("Four."));
    const { recorder } = ask({ unasked: true });
    expect((await recorder.result()).text).toBe("Four.");
    expect(recorder.of("approval")).toEqual([]);
  });

  it("can be stopped instead of answered", async () => {
    await codex.window(sessionId);
    const { run, recorder } = ask({ unasked: true });
    await recorder.approval();
    await run.cancel();
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    expect(codex.sent("thread/queue/add")).toEqual([]);
  });

  it("does not wait in the other window when no agent asked either", async () => {
    const window = await codex.window(sessionId);
    const offer = () => ask({ unasked: true, optional: true });
    codex.next(reply("Two."));
    const { run, recorder } = offer();
    const { id } = await recorder.approval();
    const forSession = optionsOf(recorder).at(-1)!;
    await run.respond(id, { optionId: forSession.id });
    expect((await recorder.result()).text).toBe("Two.");

    const isBusy = { status: "failed", error: { code: "session_busy" } };
    codex.next(script({ say: "Something long.", pauseUntil: GO_ON }));
    justBefore("thread/queue/add", () => window.ask("Take your time."));
    // The window begins with something else just then, or has begun before.
    expect(await offer().recorder.result()).toMatchObject(isBusy);
    expect(codex.queue(sessionId)).toEqual([]);
    expect(codex.sent("thread/queue/add")).toHaveLength(2);
    expect(await offer().recorder.result()).toMatchObject(isBusy);
    expect(codex.sent("thread/queue/add")).toHaveLength(2);
  });

  it.each(["", ", also behind a turn without a message"])(
    "does not even ask the human when it could only wait there%s",
    async (and) => {
      await (and ? preparingWindow() : busyWindow());
      const { recorder } = ask({ unasked: true, optional: true });
      expect((await recorder.result()).error?.code).toBe("session_busy");
      expect(recorder.of("approval")).toEqual([]);
    },
  );

  it("needs no such permission when Porta answers it itself", async () => {
    codex.next(reply("Two."));
    const { recorder } = ask({ unasked: true });
    expect((await recorder.result()).text).toBe("Two.");
    expect(recorder.of("approval")).toEqual([]);
  });
});

describe("a stop", () => {
  it("takes the prompt back while it waits", async () => {
    const window = await busyWindow();
    const { run, recorder } = ask();
    await told(recorder, "still busy");
    await run.cancel();
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    expect(codex.queue(sessionId)).toEqual([]);

    window.send(GO_ON);
    await until(async () =>
      expect(await answers()).toEqual(["One.", "Something long."]),
    );
  });

  it("takes the prompt back from behind a turn without a message", async () => {
    const window = await preparingWindow();
    // That turn has begun long before the prompt was last in the queue.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10_000 });
    const { run, recorder } = ask();
    await told(recorder, "still busy");
    await run.cancel();
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    window.send(GO_ON);
    await until(async () =>
      expect(await answers()).toEqual(["One.", "Something long."]),
    );
  });

  it("takes the prompt back at once, however long a look takes", async () => {
    adapter = codex.adapter({ timing: { ...TIMING, graceMs: 700 } });
    await busyWindow();
    const { run, recorder } = ask();
    // The last question of a look, after which Porta rests five times as long.
    const slowLook = async () => {
      await sleep(300);
      void run.cancel();
    };
    after("thread/goal/get", slowLook, 2);
    expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
    expect(codex.queue(sessionId)).toEqual([]);
  });

  it("does not hide that the other window has just begun", async () => {
    adapter = codex.adapter({ timing: { lookMs: 10, quietMs: 5_000 } });
    const window = await codex.window(sessionId);
    codex.next({
      ...script({ say: "They all pass.", pauseUntil: GO_ON }),
      staysQueuedMs: 2_000,
    });
    const { run, recorder } = ask();
    await until(async () => expect(await answers()).toHaveLength(2));
    expect(codex.queue(sessionId)).toHaveLength(1);
    await run.cancel();
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "",
      error: ONLY_THERE,
    });
    window.send(GO_ON);
    await until(async () =>
      expect(await answers()).toEqual(["One.", "They all pass."]),
    );
  });

  it("cannot reach the other window, and says so", async () => {
    await codex.window(sessionId);
    codex.next(script({ item: command("npm test") }, { hang: true }));
    const { run, recorder } = ask();
    await recorder.until(() => recorder.of("activity")[0]);
    await run.cancel();
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "",
      error: ONLY_THERE,
    });
  });

  it("is noticed when it comes from the other window", async () => {
    const window = await codex.window(sessionId);
    codex.next(script({ item: command("npm test") }, { hang: true }));
    const { recorder } = ask();
    await recorder.until(() => recorder.of("activity")[0]);
    await window.close();
    expect(await recorder.result()).toEqual({
      status: "canceled",
      text: "",
      notice: "It was stopped in another Codex client.",
    });
  });

  it("is noticed when somebody took the prompt out of the queue", async () => {
    await stoppedWindow();
    const { recorder } = ask();
    await told(recorder, "was stopped");
    const { connection } = await codex.client();
    const { data } = await connection.request<{ data: QueuedPrompt[] }>(
      "thread/queue/list",
      { threadId: sessionId },
    );
    await connection.request("thread/queue/delete", {
      threadId: sessionId,
      queuedSubmissionId: data[0].id,
    });
    expect(await recorder.result()).toEqual({
      status: "canceled",
      text: "",
      notice:
        "This message was taken out of the queue in another Codex client.",
    });
  });

  it.each([
    "",
    ", even when it is open again by then",
    ", even when a goal is left",
    ", even when a message is left",
  ])("does not hide that the other window has crashed%s", async (and) => {
    if (and.includes("goal"))
      codex.edit(sessionId, { goal: { status: "active" } });
    const window = await codex.window(sessionId);
    codex.next(script({ item: command("npm test") }, { hang: true }));
    const { recorder } = ask();
    await recorder.until(() => recorder.of("activity")[0]);
    if (and.includes("message")) await addToQueue("And then this.", "later");
    await window.kill();
    if (and.includes("open")) {
      const other = await codex.window(sessionId);
      codex.next(reply("Gone on."));
      await other.ask("Go on.");
    }
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "",
      error: {
        code: "unfinished",
        message:
          "The other Codex window was closed before Codex was done. Check what it did before you ask again.",
      },
    });
  });
});

describe("another window that has crashed", () => {
  it("is not taken for one when Porta is stopped at that moment", async () => {
    await codex.window(sessionId);
    codex.next(script({ say: "Something long.", pauseUntil: GO_ON }));
    const { recorder } = ask();
    await recorder.until(() => recorder.of("accepted")[0]);
    let closed: Promise<void> | undefined;
    // With this request, Porta finds out whether the session is still open.
    justBefore("thread/unarchive", async () => {
      closed = adapter.close();
    });
    expect((await recorder.result()).error?.code).toBe("server_stopped");
    await closed;
  });

  it.each(["", ", even when Porta has not seen it in the queue"])(
    "is not waited for when it had taken the prompt, but not begun%s",
    async (and) => {
      const window = await codex.window(sessionId);
      codex.next({ ...script({ say: "Two." }), prepareUntil: GO_ON });
      if (and) after("thread/queue/add", untilTaken);
      const { recorder } = ask();
      await untilTaken();
      await until(async () => expect(await answers()).toHaveLength(2));
      await window.kill();
      // A process that is at work writes something from time to time.
      codex.edit(sessionId, { updatedAt: 0 });
      expect((await recorder.result()).status).toBe("canceled");
    },
  );

  it("does not bring the session back from the archive", async () => {
    const window = await codex.window(sessionId);
    codex.next(script({ item: command("npm test") }, { hang: true }));
    const { recorder } = ask();
    await recorder.until(() => recorder.of("activity")[0]);
    await window.kill();
    codex.edit(sessionId, { isArchived: true });
    expect((await recorder.result()).error?.message).toContain("is archived");
    codex.edit(sessionId, (session) => {
      expect(session).toMatchObject({ isArchived: true });
      return {};
    });
  });
});

describe("after a restart of Porta, a prompt", () => {
  async function restart({
    recorder,
    request,
  }: Pick<ReturnType<typeof ask>, "recorder" | "request">) {
    await adapter.close();
    expect((await recorder.result()).error?.code).toBe("server_stopped");
    adapter = codex.adapter({ timing: TIMING });
    const nativeTurnId = recorder.of("accepted").at(0)?.nativeTurnId;
    const lost: Omit<RecoverRequest, "runId"> = {
      nativeSessionId: sessionId,
      promptId: request.promptId,
      ...(nativeTurnId ? { nativeTurnId } : {}),
    };
    return recover(adapter, lost);
  }

  it("that waits in the other window is followed again", async () => {
    const window = await busyWindow();
    const before = ask();
    await told(before.recorder, "still busy");
    const { recorder } = await restart(before);
    await told(recorder, "still busy");
    expect(codex.queue(sessionId)).toEqual(["Review the design"]);

    codex.next(reply("Two."));
    window.send(GO_ON);
    expect((await recorder.result()).text).toBe("Two.");
    expect(await answers()).toEqual(["One.", "Something long.", "Two."]);
  });

  it("that Codex works on there is followed again", async () => {
    const window = await codex.window(sessionId);
    codex.next(
      script(
        { item: command("npm test") },
        { say: "They all pass.", pauseUntil: GO_ON },
      ),
    );
    const before = ask();
    await before.recorder.until(() => before.recorder.of("activity")[0]);
    const { recorder } = await restart(before);
    await recorder.until(() => recorder.of("activity")[0]);
    await sleep(2 * TIMING.quietMs);
    expect(recorder.of("finished")).toEqual([]);
    window.send(GO_ON);
    expect((await recorder.result()).text).toBe("They all pass.");
  });

  it("that Codex has just started with there does not wait for itself", async () => {
    await codex.window(sessionId);
    codex.next(script({ say: "Something long.", pauseUntil: GO_ON }));
    const before = ask();
    await before.recorder.until(() => before.recorder.of("accepted")[0]);
    // Codex starts the turn first, and then takes the prompt out of the queue.
    await addToQueue("Review the design", before.request.promptId);
    const { recorder } = await restart(before);
    await recorder.until(() => recorder.of("accepted")[0]);
    await told(recorder, "answers there");
    expect(recorder.of("hint")).toHaveLength(1);
  });

  it("that Codex takes there at this very moment is followed", async () => {
    const window = await busyWindow();
    const before = ask();
    await told(before.recorder, "still busy");
    codex.next(reply("Two."));
    after("thread/turns/list", async () => {
      window.send(GO_ON);
      await untilTaken();
    });
    const { recorder } = await restart(before);
    expect((await recorder.result()).text).toBe("Two.");
  });

  it("that Codex prepares there is not offered to be sent again", async () => {
    const window = await codex.window(sessionId);
    codex.next({ ...script({ say: "Two." }), prepareUntil: GO_ON });
    const before = ask();
    await untilTaken();
    const { recorder } = await restart(before);
    await told(recorder, "answers there");
    window.send(GO_ON);
    expect((await recorder.result()).text).toBe("Two.");
  });

  it("does not keep Porta from stopping again", async () => {
    await busyWindow();
    const before = ask();
    await told(before.recorder, "still busy");
    const begin = CodexConnection.start.bind(CodexConnection);
    let starts = 0;
    const closed = new Promise<void>((resolve) => {
      vi.spyOn(CodexConnection, "start").mockImplementation((...args) => {
        // The first one only looks, and the second one would follow the prompt.
        if (++starts === 2) resolve(adapter.close());
        return begin(...args);
      });
    });
    const { recorder } = await restart(before);
    await closed;
    expect((await recorder.result()).error?.code).toBe("server_stopped");
  });

  it("can still be stopped while it waits", async () => {
    await busyWindow();
    const before = ask();
    await told(before.recorder, "still busy");
    const { run, recorder } = await restart(before);
    await told(recorder, "still busy");
    await run.cancel();
    expect((await recorder.result()).status).toBe("canceled");
    expect(codex.queue(sessionId)).toEqual([]);
  });

  it("that never got there can be sent again", async () => {
    const window = await preparingWindow();
    const { recorder } = recover(adapter, {
      nativeSessionId: sessionId,
      promptId: "never-sent",
    });
    await told(recorder, "answers there");
    window.send(GO_ON);
    expect(await recorder.result()).toEqual(NOT_RECEIVED);
  });

  it("that was answered is found in the archive", async () => {
    codex.next(reply("Two."));
    const before = ask();
    await before.recorder.result();
    codex.edit(sessionId, { isArchived: true });
    const { recorder } = recover(adapter, {
      nativeSessionId: sessionId,
      promptId: before.request.promptId,
    });
    expect((await recorder.result()).text).toBe("Two.");
  });

  it("does not get its session out of the archive with an older Codex", async () => {
    codex.forget("thread/queue/", "thread/goal/");
    codex.next(script({ item: command("npm test") }, { hang: true }));
    const before = ask();
    await before.recorder.until(() => before.recorder.of("activity")[0]);
    killOwnProcess();
    await before.recorder.result();
    codex.edit(sessionId, { isArchived: true });
    const { recorder } = recover(adapter, {
      nativeSessionId: sessionId,
      promptId: before.request.promptId,
    });
    expect((await recorder.result()).status).toBe("interrupted");
    expect(codex.sent("thread/unarchive")).toEqual([]);
  });

  it("that nobody has taken is not sent by itself", async () => {
    const window = await stoppedWindow();
    const before = ask();
    await told(before.recorder, "was stopped");
    await window.close();
    const { recorder } = await restart(before);
    expect(await recorder.result()).toEqual(NOT_RECEIVED);
    expect(codex.queue(sessionId)).toEqual([]);
    expect(await answers()).toEqual(["One.", ""]);
  });

  it("that Porta itself was working on is not taken for one of a window", async () => {
    codex.next(script({ item: command("npm test") }, { hang: true }));
    const { recorder: lost, request } = ask();
    await lost.until(() => lost.of("activity")[0]);
    for (const pid of codex.running()) process.kill(pid, "SIGKILL");
    await lost.result();

    const { recorder } = recover(codex.adapter({ timing: TIMING }), {
      nativeSessionId: sessionId,
      promptId: request.promptId,
    });
    expect(await recorder.result()).toEqual({
      status: "interrupted",
      text: "",
    });
  });
});
