/**
 * What every adapter must do, whichever agent is behind it.
 *
 * Each adapter runs this suite against a fake of its agent. A fake speaks the
 * agent's real protocol, so the adapter under test is the shipped code.
 */

import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  AdapterRun,
  AgentAdapter,
  RunEvent,
  RunRequest,
  RunResult,
} from "../adapters/types.js";
import type { ApprovalRequest, Attachment } from "../contract/index.js";
import type { AgentBehavior } from "./behavior.js";
import { PIXELS } from "./pictures.js";

export interface AdapterContractHarness {
  adapter: AgentAdapter;
  /** A project directory the fake agent accepts. */
  cwd: string;
  /** Queues what the agent does with the next prompt. */
  next(behavior: AgentBehavior): void;
  /** Every prompt that reached the agent, in order. */
  prompts(): string[];
  /** Every picture that reached the agent, in order. */
  images(): Attachment[];
  /** A new adapter over the same native sessions, as after a restart. */
  restart(): Promise<AgentAdapter>;
  dispose(): Promise<void>;
}

export interface AdapterContractOptions {
  /** How a run ends when the agent disappears. Default "failed". */
  crashStatus?: RunResult["status"];
  /** How long to wait for each step. A real agent needs longer than a fake. */
  timeoutMs?: number;
}

/** Collects the events of one run and lets a test wait for them. */
export class RunRecorder {
  readonly events: RunEvent[] = [];
  private readonly waiters = new Set<() => void>();

  readonly listener = (event: RunEvent): void => {
    this.events.push(event);
    for (const waiter of [...this.waiters]) waiter();
  };

  of<T extends RunEvent["type"]>(type: T): Extract<RunEvent, { type: T }>[] {
    return this.events.filter(
      (event): event is Extract<RunEvent, { type: T }> => event.type === type,
    );
  }

  /** The text the reader has seen the agent write so far. */
  draft(): string {
    return this.of("draft").reduce(
      (text, event) => text.slice(0, event.offset) + event.text,
      "",
    );
  }

  async until<T>(find: () => T | undefined, timeoutMs = 5_000): Promise<T> {
    const found = find();
    if (found !== undefined) return found;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        reject(
          new Error(
            `Timed out. Events: ${JSON.stringify(this.events, null, 1)}`,
          ),
        );
      }, timeoutMs);
      const check = () => {
        const value = find();
        if (value === undefined) return;
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(value);
      };
      this.waiters.add(check);
    });
  }

  result(timeoutMs?: number): Promise<RunResult> {
    return this.until(() => this.of("finished")[0]?.result, timeoutMs);
  }

  approval(timeoutMs?: number): Promise<ApprovalRequest> {
    return this.until(() => this.of("approval")[0]?.request, timeoutMs);
  }
}

const settle = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

export function describeAdapterContract(
  name: string,
  setup: () => Promise<AdapterContractHarness>,
  { crashStatus = "failed", timeoutMs = 5_000 }: AdapterContractOptions = {},
): void {
  describe(`${name} adapter contract`, { timeout: timeoutMs * 4 }, () => {
    let harness: AdapterContractHarness;

    beforeEach(async () => {
      harness = await setup();
    });

    afterEach(async () => {
      await harness.dispose();
    });

    const request = (overrides: Partial<RunRequest> = {}): RunRequest => ({
      runId: `run_${randomUUID()}`,
      cwd: harness.cwd,
      prompt: "Review the design",
      promptId: randomUUID(),
      access: "ask",
      ...overrides,
    });

    const start = (
      overrides: Partial<RunRequest> = {},
      adapter = harness.adapter,
    ): { run: AdapterRun; recorder: RunRecorder; request: RunRequest } => {
      const recorder = new RunRecorder();
      const sent = request(overrides);
      return {
        run: adapter.startRun(sent, recorder.listener),
        recorder,
        request: sent,
      };
    };

    /** One finished turn. Returns the IDs later steps need. */
    const complete = async (
      text: string,
      overrides: Partial<RunRequest> = {},
    ) => {
      harness.next({ kind: "reply", text });
      const { recorder, request: sent } = start(overrides);
      const result = await recorder.result(timeoutMs);
      expect(result.status).toBe("completed");
      return {
        result,
        recorder,
        request: sent,
        sessionId: recorder.of("session")[0].nativeSessionId,
        turnId: recorder.of("accepted")[0].nativeTurnId,
      };
    };

    const expectOneEnding = async (recorder: RunRecorder) => {
      await settle();
      expect(recorder.of("finished")).toHaveLength(1);
      expect(recorder.events.at(-1)?.type).toBe("finished");
    };

    it("is ready when the agent is installed", async () => {
      expect((await harness.adapter.status()).state).toBe("ready");
    });

    it("streams a reply from a new session in order", async () => {
      const text =
        "The design holds.\n\nOne concern: the store has a **single** writer.";
      const { recorder, result } = await complete(text);

      expect(result.text).toBe(text);
      expect(recorder.draft()).toBe(text);
      const order = recorder.events.map((event) => event.type);
      expect(order.indexOf("session")).toBeLessThan(order.indexOf("accepted"));
      expect(order.indexOf("accepted")).toBeLessThan(order.indexOf("draft"));
      expect(recorder.of("accepted")).toHaveLength(1);
      expect(harness.prompts()).toEqual(["Review the design"]);
      await expectOneEnding(recorder);
    });

    it("keeps a prompt with markup and line breaks intact", async () => {
      const prompt =
        'Line one\n\n<b>"quoted"</b> \\ `code` $HOME %PATH% 日本語 🚀\nlast';
      await complete("Done.", { prompt });
      expect(harness.prompts()).toEqual([prompt]);
    });

    it("gives the agent the context before the prompt", async () => {
      const context = "Message 1 from Codex:\nUse a map.\n";
      const { sessionId } = await complete("Done.", { context });
      const whole = `${context}\n\nReview the design`;
      expect(harness.prompts()).toEqual([whole]);
      const history = await harness.adapter.readSession(sessionId, {
        limit: 10,
      });
      expect(history?.turns.map(({ prompt }) => prompt)).toEqual([whole]);
    });

    it("shows the agent the pictures", async () => {
      const images = [PIXELS.red, PIXELS.gray];
      const context = "Message 1 from Codex, with picture 1:\nUse a map.\n";
      await complete("Done.", { context, images });
      expect(harness.prompts()).toEqual([`${context}\n\nReview the design`]);
      expect(harness.images()).toEqual(images);
    });

    it("takes a picture without any words", async () => {
      const images = [PIXELS.red];
      const { turnId, sessionId } = await complete("A plan.", {
        prompt: "",
        images,
      });
      expect(harness.images()).toEqual(images);
      const history = await harness.adapter.readSession(sessionId, {
        limit: 10,
      });
      expect(history?.turns).toMatchObject([{ id: turnId, answer: "A plan." }]);
    });

    it("reads pictures back only when it is asked to", async () => {
      const { red: first, blue: second } = PIXELS;
      const { sessionId } = await complete("Two.", { images: [first, second] });
      await complete("One.", { nativeSessionId: sessionId, images: [second] });
      await complete("None.", { nativeSessionId: sessionId });
      const read = async (withImages?: boolean) => {
        const history = await harness.adapter.readSession(sessionId, {
          limit: 10,
          withImages,
        });
        return history!.turns.map((turn) => [turn.images, turn.missingImages]);
      };
      expect(await read()).toEqual([
        [undefined, 2],
        [undefined, 1],
        [undefined, undefined],
      ]);
      expect(await read(true)).toEqual([
        [[first, second], undefined],
        [[second], undefined],
        [undefined, undefined],
      ]);
    });

    it("continues the same session", async () => {
      const first = await complete("First answer.");
      const second = await complete("Second answer.", {
        nativeSessionId: first.sessionId,
        prompt: "And now?",
      });

      expect(second.sessionId).toBe(first.sessionId);
      expect(second.turnId).not.toBe(first.turnId);
      const history = await harness.adapter.readSession(first.sessionId, {
        limit: 10,
      });
      expect(history?.turns.map((turn) => [turn.prompt, turn.answer])).toEqual([
        ["Review the design", "First answer."],
        ["And now?", "Second answer."],
      ]);
    });

    it("reads a turn under the ID the run reported", async () => {
      const run = await complete("An answer.");
      const history = await harness.adapter.readSession(run.sessionId, {
        limit: 10,
      });

      expect(history?.session.nativeSessionId).toBe(run.sessionId);
      expect(history?.turns.at(-1)).toMatchObject({
        id: run.turnId,
        status: "completed",
        prompt: "Review the design",
        answer: "An answer.",
      });
      expect(history?.truncated).toBe(false);
    });

    it("returns null for a history that did not change", async () => {
      const run = await complete("An answer.");
      const before = await harness.adapter.readSession(run.sessionId, {
        limit: 10,
      });
      const unlessRevision = before!.revision;

      expect(
        await harness.adapter.readSession(run.sessionId, {
          limit: 10,
          unlessRevision,
        }),
      ).toBeNull();
      await complete("Another.", { nativeSessionId: run.sessionId });
      const after = await harness.adapter.readSession(run.sessionId, {
        limit: 10,
        unlessRevision,
      });
      expect(after?.turns).toHaveLength(2);
    });

    it("limits a long history to its newest turns", async () => {
      const first = await complete("One.");
      await complete("Two.", { nativeSessionId: first.sessionId });
      await complete("Three.", { nativeSessionId: first.sessionId });

      const history = await harness.adapter.readSession(first.sessionId, {
        limit: 2,
      });
      expect(history?.turns.map((turn) => turn.answer)).toEqual([
        "Two.",
        "Three.",
      ]);
      expect(history?.truncated).toBe(true);
    });

    it("lists and searches sessions by project", async () => {
      const run = await complete("The keyword is marmalade.");
      const project = basename(harness.cwd);
      const ids = async (query: { project?: string; text?: string }) =>
        (
          await harness.adapter.listSessions({ limit: 20, ...query })
        ).sessions.map((session) => session.nativeSessionId);

      expect(await ids({})).toContain(run.sessionId);
      expect(await ids({ project })).toContain(run.sessionId);
      expect(await ids({ project: harness.cwd })).toContain(run.sessionId);
      expect(await ids({ project: "some-other-project" })).not.toContain(
        run.sessionId,
      );
      expect(await ids({ text: "Review the design" })).toContain(run.sessionId);
      expect(await ids({ text: project.toUpperCase() })).toContain(
        run.sessionId,
      );
      expect(await ids({ text: "no such text anywhere" })).not.toContain(
        run.sessionId,
      );
      if (harness.adapter.capabilities.searchContent) {
        expect(await ids({ text: "MARMALADE" })).toContain(run.sessionId);
      }

      const { sessions } = await harness.adapter.listSessions({ limit: 20 });
      const session = sessions.find((s) => s.nativeSessionId === run.sessionId);
      expect(session?.project).toEqual({ name: project, path: harness.cwd });
      expect(Number.isNaN(Date.parse(session?.updatedAt ?? ""))).toBe(false);
    });

    it("says when a list was cut short", async () => {
      await complete("One.");
      await complete("Two.");
      const page = await harness.adapter.listSessions({ limit: 1 });
      expect(page.sessions).toHaveLength(1);
      expect(page.truncated).toBe(true);
    });

    it("continues in a copy and leaves the original alone", async ({
      skip,
    }) => {
      skip(!harness.adapter.capabilities.copySessions, "makes no copies");
      const original = await complete("Original answer.");
      const copy = await complete("Copied answer.", {
        nativeSessionId: original.sessionId,
        copy: true,
        prompt: "Continue here",
      });

      expect(copy.sessionId).not.toBe(original.sessionId);
      const kept = await harness.adapter.readSession(original.sessionId, {
        limit: 10,
      });
      expect(kept?.turns.map((turn) => turn.answer)).toEqual([
        "Original answer.",
      ]);
      const copied = await harness.adapter.readSession(copy.sessionId, {
        limit: 10,
      });
      expect(copied?.turns.at(-1)).toMatchObject({
        id: copy.turnId,
        answer: "Copied answer.",
      });
    });

    it("reports a command and its result", async () => {
      harness.next({
        kind: "command",
        command: "git status",
        output: "nothing to commit",
        text: "The tree is clean.",
      });
      const { recorder } = start();
      expect((await recorder.result(timeoutMs)).text).toBe(
        "The tree is clean.",
      );

      const commands = recorder
        .of("activity")
        .filter((event) => event.item.kind === "command");
      const last = commands.at(-1)!;
      expect(new Set(commands.map((event) => event.id)).size).toBe(1);
      expect(last.item).toMatchObject({ kind: "command", status: "done" });
      expect(last.item.kind === "command" && last.item.command).toContain(
        "git status",
      );
      expect(last.item.kind === "command" && last.item.output).toContain(
        "nothing to commit",
      );
    });

    for (const intent of ["allow", "deny"] as const) {
      it(`waits for the human and passes on "${intent}"`, async () => {
        harness.next({
          kind: "ask_command",
          command: "touch notes.txt",
          allowed: "Created the file.",
          denied: "I left the project alone.",
        });
        const { run, recorder } = start();
        const approval = await recorder.approval(timeoutMs);

        expect(approval.subject).toContain("touch notes.txt");
        const intents = approval.options.map((option) => option.intent);
        expect(intents[0]).toBe("deny");
        expect(new Set(intents.slice(1))).toEqual(new Set(["allow"]));
        await settle();
        expect(recorder.of("finished")).toHaveLength(0);

        await expect(
          run.respond("not-a-request", { optionId: "x" }),
        ).rejects.toThrow();
        const option = approval.options.at(intent === "allow" ? -1 : 0)!;
        await run.respond(approval.id, { optionId: option.id });

        expect((await recorder.result(timeoutMs)).text).toBe(
          intent === "allow"
            ? "Created the file."
            : "I left the project alone.",
        );
        await expect(
          run.respond(approval.id, { optionId: option.id }),
        ).rejects.toThrow();
        await expectOneEnding(recorder);
      });
    }

    it("asks a question and passes on the answer", async () => {
      harness.next({
        kind: "ask_question",
        question: "Which store?",
        options: ["Files", "SQLite"],
      });
      const { run, recorder } = start();
      const approval = await recorder.approval(timeoutMs);

      expect(approval.kind).toBe("question");
      const [question] = approval.questions!;
      expect(question.text).toBe("Which store?");
      const choice = question.options.find(
        (option) => option.label === "SQLite",
      )!;
      await run.respond(approval.id, {
        answers: [{ questionId: question.id, optionIds: [choice.id] }],
      });
      expect((await recorder.result(timeoutMs)).text).toBe("SQLite");
    });

    it("goes on when the human skips a question", async () => {
      harness.next({
        kind: "ask_question",
        question: "Which store?",
        options: ["Files", "SQLite"],
      });
      const { run, recorder } = start();
      const { id, options } = await recorder.approval(timeoutMs);

      expect(options).toMatchObject([{ intent: "deny" }]);
      await run.respond(id, { optionId: options[0].id });
      expect(await recorder.result(timeoutMs)).toMatchObject({
        status: "completed",
        text: "Skipped",
      });
    });

    it("cancels a run and keeps what was written", async () => {
      harness.next({ kind: "hang", partial: "Thinking about the first" });
      const { run, recorder } = start();
      await recorder.until(
        () =>
          recorder.draft() === "Thinking about the first" ? true : undefined,
        timeoutMs,
      );
      await run.cancel();

      expect(await recorder.result(timeoutMs)).toMatchObject({
        status: "canceled",
        text: "Thinking about the first",
      });
      await expectOneEnding(recorder);
    });

    for (const [moment, eventType] of [
      ["is about to get", "session"],
      ["has only just got", "accepted"],
    ]) {
      it(`stops an agent that ${moment} the prompt`, async () => {
        harness.next({ kind: "hang", partial: "Working" });
        const recorder = new RunRecorder();
        let stoppedAt = 0;
        const run = harness.adapter.startRun(request(), (event) => {
          recorder.listener(event);
          if (event.type !== eventType) return;
          stoppedAt = Date.now();
          void run.cancel();
        });
        const result = await recorder.result(timeoutMs * 2);
        // Otherwise Porta gave up waiting, and the agent may still be working.
        expect(result.error).toBeUndefined();
        expect(result.status).toBe("canceled");
        expect(Date.now() - stoppedAt).toBeLessThan(timeoutMs / 2);
      });
    }

    it("ends open runs when the adapter closes", async () => {
      harness.next({ kind: "hang", partial: "Working" });
      const { recorder } = start();
      await recorder.until(
        () => (recorder.draft() ? true : undefined),
        timeoutMs,
      );
      await harness.adapter.close();

      expect(["canceled", "interrupted", "failed"]).toContain(
        (await recorder.result(timeoutMs)).status,
      );
      await expectOneEnding(recorder);
    });

    it("reports an error from the agent once", async () => {
      harness.next({ kind: "fail", message: "The model is overloaded" });
      const { recorder } = start();
      const result = await recorder.result(timeoutMs);

      expect(result.status).toBe("failed");
      expect(result.error?.message).toContain("The model is overloaded");
      await expectOneEnding(recorder);
    });

    it("ends the run when the agent disappears", async () => {
      harness.next({ kind: "crash", partial: "Half an ans" });
      const { recorder } = start();
      const result = await recorder.result(timeoutMs);

      expect(result.status).toBe(crashStatus);
      expect(result.text).toBe("Half an ans");
      expect(result.error?.message).toBeTruthy();
      await expectOneEnding(recorder);
    });

    it("explains a session that does not exist", async () => {
      const nativeSessionId = randomUUID();
      const { recorder } = start({ nativeSessionId });
      const result = await recorder.result(timeoutMs);

      expect(result).toMatchObject({
        status: "failed",
        error: { code: "session_not_found" },
      });
      expect(harness.prompts()).toEqual([]);
      await expect(
        harness.adapter.readSession(nativeSessionId, { limit: 1 }),
      ).rejects.toMatchObject({ code: "session_not_found" });
    });

    it("recovers a finished run without sending it again", async () => {
      const run = await complete("The answer that was nearly lost.");
      const adapter = await harness.restart();
      const recorder = new RunRecorder();
      adapter.recoverRun(
        {
          runId: run.request.runId,
          nativeSessionId: run.sessionId,
          nativeTurnId: run.turnId,
          promptId: run.request.promptId,
        },
        recorder.listener,
      );

      expect(await recorder.result(timeoutMs)).toMatchObject({
        status: "completed",
        text: "The answer that was nearly lost.",
      });
      expect(harness.prompts()).toHaveLength(1);
      await expectOneEnding(recorder);
    });

    it("reports how a run ended, although it is asked to stop at once", async () => {
      const run = await complete("Done before the stop.");
      const adapter = await harness.restart();
      const recorder = new RunRecorder();
      const recovered = adapter.recoverRun(
        {
          runId: run.request.runId,
          nativeSessionId: run.sessionId,
          nativeTurnId: run.turnId,
          promptId: run.request.promptId,
        },
        recorder.listener,
      );
      await recovered.cancel();
      expect(await recorder.result(timeoutMs)).toMatchObject({
        status: "completed",
        text: "Done before the stop.",
      });
      await expectOneEnding(recorder);
    });

    it("reports a run that no session knows", async () => {
      const run = await complete("Unrelated.");
      const adapter = await harness.restart();
      for (const nativeSessionId of [run.sessionId, undefined]) {
        const recorder = new RunRecorder();
        adapter.recoverRun(
          {
            runId: `run_${randomUUID()}`,
            nativeSessionId,
            promptId: randomUUID(),
          },
          recorder.listener,
        );
        expect(await recorder.result(timeoutMs)).toMatchObject({
          status: "interrupted",
          text: "",
        });
      }
      expect(harness.prompts()).toHaveLength(1);
    });
  });
}
