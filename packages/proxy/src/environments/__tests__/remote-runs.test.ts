import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { RunRecorder } from "../../testing/adapter-contract.js";
import { picture, upload } from "../../testing/pictures.js";
import type { LinkServerTiming } from "../link-server.js";
import {
  commandApproval,
  DrivenAgent,
  LinkLab,
  runRequest,
  waitFor,
  type Machine,
} from "./link-lab.js";

describe("a run on another machine", () => {
  let lab: LinkLab;
  let laptop: Machine;
  let agent: DrivenAgent;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.useRealTimers();
    await lab.close();
    vi.restoreAllMocks();
  });

  const connect = async (timing?: Partial<LinkServerTiming>) => {
    lab = await LinkLab.open(timing);
    agent = new DrivenAgent();
    laptop = await lab.connectMachine("Laptop", [agent], timing);
  };

  const start = (request = runRequest()) => {
    const recorder = new RunRecorder();
    const run = laptop.agent("scripted").startRun(request, recorder.listener);
    return { run, recorder, request };
  };

  /** Looks a run up again, as the server does when the machine is back. */
  const recover = (
    request: { runId: string; promptId: string },
    first: RunRecorder,
  ) => {
    const recorder = new RunRecorder();
    const run = laptop.agent("scripted").recoverRun(
      {
        runId: request.runId,
        promptId: request.promptId,
        nativeSessionId: first.of("session")[0].nativeSessionId,
        nativeTurnId: first.of("accepted")[0]?.nativeTurnId,
      },
      recorder.listener,
    );
    return { run, recorder };
  };

  const interrupt = async () => {
    laptop.network.cut();
    await laptop.offline();
  };

  const reconnect = async () => {
    laptop.network.restore();
    await laptop.online();
  };

  const written = (recorder: RunRecorder, text: string) =>
    recorder.until(() => (recorder.draft() === text ? true : undefined));

  describe("when the machine is back in time", () => {
    it("goes on with everything it missed, and repeats nothing", async () => {
      await connect();
      const { recorder } = start();
      const turn = await agent.turn();
      const command = { kind: "command", command: "git status" } as const;
      turn.write("One");
      turn.activity("c1", { ...command, status: "running" });
      turn.activity("c2", { ...command, status: "done" });
      await recorder.until(() => recorder.of("activity")[1]);

      await interrupt();
      turn.write("One, two");
      turn.activity("c1", { ...command, status: "done", output: "clean" });
      await reconnect();

      await written(recorder, "One, two");
      turn.write("One, two, three");
      turn.finish("One, two, three.");
      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "One, two, three.",
      });
      expect(recorder.events.map((event) => event.type)).toEqual([
        "session",
        "accepted",
        "draft",
        "activity",
        "activity",
        "draft",
        "activity",
        "draft",
        "finished",
      ]);
      expect(
        recorder.of("activity").map(({ id, item }) => [id, item.status]),
      ).toEqual([
        ["c1", "running"],
        ["c2", "done"],
        ["c1", "done"],
      ]);
      expect(agent.started).toHaveLength(1);
      expect(agent.recovered).toEqual([]);
    });

    it("reports an answer that was finished in the meantime", async () => {
      await connect();
      const { recorder } = start();
      const turn = await agent.turn();
      await interrupt();
      turn.write("All");
      turn.finish("All done.");
      await reconnect();

      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "All done.",
      });
      expect(recorder.of("finished")).toHaveLength(1);
      expect(agent.started).toHaveLength(1);
    });

    it("starts a run whose order was lost on the way", async () => {
      await connect();
      laptop.network.losesOrders = true;
      const { recorder } = start();
      await interrupt();
      expect(agent.started).toEqual([]);

      await reconnect();
      (await agent.turn()).finish("Better late.");
      expect((await recorder.result()).text).toBe("Better late.");
      expect(agent.started).toHaveLength(1);
    });

    it("does not end a run that waited, once its machine is back", async () => {
      await connect();
      const { recorder } = start();
      const turn = await agent.turn();
      await recorder.until(() => recorder.of("accepted")[0]);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await interrupt();
      await reconnect();
      vi.advanceTimersByTime(10 * 60_000);
      vi.useRealTimers();
      turn.finish("Still here.");
      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "Still here.",
      });
    });

    it("does not start a run again whose answers were lost", async () => {
      await connect();
      laptop.network.losesAnswers = true;
      const { recorder } = start();
      const turn = await agent.turn();
      await interrupt();
      expect(recorder.events).toEqual([]);

      await reconnect();
      await recorder.until(() => recorder.of("accepted")[0]);
      turn.finish("Once.");
      expect((await recorder.result()).text).toBe("Once.");
      expect(agent.started).toHaveLength(1);
    });
  });

  describe("when the machine stays away", () => {
    it("ends as interrupted and finds the answer later", async () => {
      await connect({ graceMs: 20 });
      const { recorder, request } = start();
      const turn = await agent.turn();
      turn.write("Half of");
      await written(recorder, "Half of");

      await interrupt();
      const result = await recorder.result();
      expect(result).toMatchObject({
        status: "interrupted",
        text: "Half of",
        error: { code: "connection_lost" },
      });
      expect(result.error?.message).toContain("Laptop");
      expect(result.error?.message).toContain("may still be working");

      turn.finish("Half of it was missing.");
      await reconnect();
      const later = recover(request, recorder);
      expect(await later.recorder.result()).toEqual({
        status: "completed",
        text: "Half of it was missing.",
      });
      expect(recorder.of("finished")).toHaveLength(1);
      expect(agent.started).toHaveLength(1);
      // The program there still had the run, so it did not ask the agent.
      expect(agent.recovered).toEqual([]);
    });

    it("joins a run that is still going, with its open request", async () => {
      await connect({ graceMs: 20 });
      const { recorder, request } = start();
      const turn = await agent.turn();
      await recorder.until(() => recorder.of("accepted")[0]);
      await interrupt();
      await recorder.result();
      const answer = turn.ask(commandApproval());
      await reconnect();

      const { run, recorder: joined } = recover(request, recorder);
      const approval = await joined.approval();
      await run.respond(approval.id, { optionId: "yes" });
      expect(await answer).toEqual({ optionId: "yes" });
      turn.finish("Created the file.");
      expect((await joined.result()).text).toBe("Created the file.");
    });

    it("asks the agent about a result that is not kept any more", async () => {
      lab = await LinkLab.open({ graceMs: 20 });
      agent = new DrivenAgent();
      laptop = await lab.connectMachine("Laptop", [agent], {
        keepResultMs: -1,
      });
      const { recorder, request } = start();
      const turn = await agent.turn();
      await recorder.until(() => recorder.of("accepted")[0]);
      await interrupt();
      await recorder.result();
      turn.finish("From the session.");
      await reconnect();
      start(); // A new run makes the machine tidy up.
      await agent.turn(2);

      const later = recover(request, recorder);
      expect((await later.recorder.result()).text).toBe("From the session.");
      expect(agent.recovered).toHaveLength(1);
      expect(agent.started).toHaveLength(2);
    });

    it("refuses new work and names the machine", async () => {
      await connect();
      await interrupt();
      const { recorder } = start();
      expect(recorder.events).toEqual([]); // Never within the call itself.
      const result = await recorder.result();
      expect(result).toMatchObject({
        status: "failed",
        error: { code: "environment_offline" },
      });
      expect(result.error?.message).toContain("Laptop is offline");

      const lookup = new RunRecorder();
      const adapter = laptop.agent("scripted");
      adapter.recoverRun(
        { runId: "run_1", nativeSessionId: "s1", promptId: "p1" },
        lookup.listener,
      );
      // How that run went is unknown. It did not fail.
      expect(await lookup.result()).toMatchObject({
        status: "interrupted",
        error: { code: "environment_offline" },
      });
      for (const call of [
        () => adapter.status(),
        () => adapter.listSessions({ limit: 5 }),
        () => adapter.readSession("s1", { limit: 5 }),
      ]) {
        await expect(call()).rejects.toMatchObject({
          code: "environment_offline",
          message: expect.stringContaining("Laptop"),
        });
      }
      await reconnect();
      expect(agent.started).toEqual([]);
    });
  });

  it("does not take a long message on a slow line for silence", async () => {
    // Only the test moves the clock, so a slow computer changes nothing.
    vi.useFakeTimers({ toFake: ["Date"] });
    const clock = setInterval(() => vi.setSystemTime(Date.now() + 1), 1);
    onTestFinished(() => clearInterval(clock));
    await connect({ heartbeatMs: 50 });
    laptop.network.chunkBytes = 1_000;

    const images = upload(picture("plan", { size: 75_000 }));
    const { recorder } = start(runRequest({ images }));
    const turn = await agent.turn();
    expect(turn.request.images).toEqual(images);
    turn.finish("Well. ".repeat(20_000));
    expect((await recorder.result()).text).toHaveLength(120_000);
    expect(laptop.network.attempts).toHaveLength(1);
  });

  describe("when this machine slept for days", () => {
    /** Timers stand still during sleep. Only the clock shows how long it was. */
    const sleep = async () => {
      vi.useFakeTimers({
        toFake: ["Date"],
        now: Date.now() + 2 * 24 * 60 * 60_000,
      });
      await interrupt();
      await reconnect();
    };

    it("still gets the answer", async () => {
      await connect();
      laptop.network.losesAnswers = true;
      const { recorder } = start();
      (await agent.turn()).finish("Done long ago.");
      await sleep();
      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "Done long ago.",
      });
      expect(agent.started).toHaveLength(1);
    });

    it("does not start what was lost on the way", async () => {
      await connect();
      laptop.network.losesOrders = true;
      const { recorder } = start();
      await sleep();
      expect(await recorder.result()).toMatchObject({
        status: "interrupted",
        error: {
          code: "server_stopped",
          message: expect.stringContaining("may have received"),
        },
      });
      expect(agent.started).toEqual([]);
    });
  });

  describe("that the human stops while the machine is away", () => {
    const aborted = (signal: AbortSignal) =>
      waitFor(() => expect(signal.aborted).toBe(true));

    it.each([
      ["for a moment", 60_000],
      ["for longer than a run waits", 20],
    ])("ends there, when that is %s", async (_case, graceMs) => {
      await connect({ graceMs });
      const { run, recorder } = start();
      const turn = await agent.turn();
      turn.write("Half");
      await written(recorder, "Half");
      await interrupt();
      await run.cancel();
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(turn.signal.aborted).toBe(false);

      await reconnect();
      await aborted(turn.signal);
      expect(await recorder.result()).toEqual({
        status: "canceled",
        text: "Half",
      });
      expect(agent.started).toHaveLength(1);
    });

    it("ends there, when the connection breaks at the same moment", async () => {
      await connect();
      const { run, recorder } = start();
      const turn = await agent.turn();
      laptop.network.losesOrders = true;
      const canceled = run.cancel();
      await interrupt();
      await canceled;
      await reconnect();
      await aborted(turn.signal);
      expect((await recorder.result()).status).toBe("canceled");
    });

    it("never starts, when its order was lost on the way", async () => {
      await connect();
      laptop.network.losesOrders = true;
      const { run, recorder } = start();
      await interrupt();
      await run.cancel();
      await reconnect();
      expect(await recorder.result()).toEqual({ status: "canceled", text: "" });
      expect(agent.started).toEqual([]);
    });
  });

  it("is found again without its session, as long as the program runs", async () => {
    await connect({ graceMs: 20 });
    laptop.network.losesAnswers = true;
    const { recorder, request } = start();
    const turn = await agent.turn();
    await interrupt();
    expect((await recorder.result()).error?.code).toBe("connection_lost");
    expect(recorder.of("session")).toEqual([]);
    await reconnect();

    const joined = new RunRecorder();
    const { runId, promptId } = request;
    laptop.agent("scripted").recoverRun({ runId, promptId }, joined.listener);
    turn.finish("Still here.");
    expect(await joined.result()).toEqual({
      status: "completed",
      text: "Still here.",
    });
    expect(joined.of("session")).toHaveLength(1);
    expect(agent.started).toHaveLength(1);
  });

  it("lets the listener start the next run when one is lost", async () => {
    await connect({ graceMs: 20 });
    const next = new RunRecorder();
    const adapter = laptop.agent("scripted");
    adapter.startRun(runRequest(), (event) => {
      if (event.type === "finished")
        adapter.startRun(runRequest(), next.listener);
    });
    await agent.turn();
    await interrupt();
    // It never left this machine, so nobody can still be working on it.
    expect(await next.result()).toMatchObject({
      status: "failed",
      error: { code: "environment_offline" },
    });
  });

  describe("with an open request", () => {
    it("does not keep an answer for later", async () => {
      await connect();
      const { run, recorder } = start();
      const turn = await agent.turn();
      const answer = turn.ask(commandApproval());
      const approval = await recorder.approval();

      await interrupt();
      await expect(
        run.respond(approval.id, { optionId: "yes" }),
      ).rejects.toMatchObject({ code: "environment_offline" });
      await reconnect();
      await laptop.agent("scripted").status();
      expect(recorder.of("approval_closed")).toEqual([]);

      await run.respond(approval.id, { optionId: "no" });
      expect(await answer).toEqual({ optionId: "no" });
    });

    it("learns that a lost answer did not arrive", async () => {
      await connect({ callMs: 100 });
      const { run, recorder } = start();
      const turn = await agent.turn();
      void turn.ask(commandApproval());
      const { id } = await recorder.approval();

      laptop.network.losesOrders = true;
      await expect(run.respond(id, { optionId: "yes" })).rejects.toMatchObject({
        code: "connection_lost",
      });
      expect(recorder.of("approval")).toHaveLength(1);
      await interrupt();
      await reconnect();
      const again = await recorder.until(() => recorder.of("approval")[1]);
      expect(again).toEqual(recorder.of("approval")[0]);

      // Once is enough.
      await interrupt();
      await reconnect();
      await laptop.agent("scripted").status();
      expect(recorder.of("approval")).toHaveLength(2);
    });

    it("reports its own answer as such, and only once", async () => {
      await connect();
      const { run, recorder } = start();
      const turn = await agent.turn();
      const answer = turn.ask(commandApproval());
      const approval = await recorder.approval();
      await run.respond(approval.id, { optionId: "yes" });
      await answer;
      await interrupt();
      await reconnect();
      turn.finish("Created the file.");
      await recorder.result();
      expect(recorder.of("approval_closed")).toEqual([
        {
          type: "approval_closed",
          approvalId: "a1",
          response: { optionId: "yes" },
        },
      ]);
      expect(recorder.of("approval")).toHaveLength(1);
    });

    it("throws away an answer that was stuck while the machine slept", async () => {
      await connect();
      const { run, recorder } = start();
      const turn = await agent.turn();
      const answered = vi.fn();
      const answer = turn.ask(commandApproval()).then(answered);
      const approval = await recorder.approval();

      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60_000 });
      await expect(
        run.respond(approval.id, { optionId: "yes" }),
      ).rejects.toMatchObject({
        code: "connection_lost",
      });
      vi.useRealTimers();
      await laptop.online();
      await laptop.agent("scripted").status();
      expect(answered).not.toHaveBeenCalled();

      await run.respond(approval.id, { optionId: "no" });
      await answer;
      expect(answered).toHaveBeenCalledWith({ optionId: "no" });
    });

    it("learns that a request was settled in the meantime", async () => {
      await connect();
      const { recorder } = start();
      const turn = await agent.turn();
      void turn.ask(commandApproval("a1"));
      void turn.ask(commandApproval("a2"));
      await recorder.until(() => recorder.of("approval")[1]);
      await interrupt();
      turn.closeApproval("a1");
      await reconnect();

      await recorder.until(() => recorder.of("approval_closed")[0]);
      expect(recorder.of("approval_closed")).toEqual([
        { type: "approval_closed", approvalId: "a1" },
      ]);
      expect(recorder.of("approval")).toHaveLength(2);
    });

    it("learns which answer arrived when the receipts were lost", async () => {
      await connect({ callMs: 100 });
      const { run, recorder } = start();
      const turn = await agent.turn();
      const answer = turn.ask(commandApproval());
      const { id } = await recorder.approval();

      laptop.network.losesAnswers = true;
      await expect(run.respond(id, { optionId: "no" })).rejects.toMatchObject({
        code: "connection_lost",
        message: expect.stringContaining("did not answer in time"),
      });
      expect(await answer).toEqual({ optionId: "no" });
      const second = run.respond(id, { optionId: "yes" });
      laptop.network.cut();
      await expect(second).rejects.toMatchObject({ code: "connection_lost" });
      await reconnect();

      const closed = await recorder.until(
        () => recorder.of("approval_closed")[0],
      );
      expect(closed.response).toEqual({ optionId: "no" });
    });
  });

  describe("with an agent that is slow to take an answer", () => {
    let accept: () => void;

    /** The run, once it has asked for something. */
    const startSlowly = async () => {
      const accepted = new Promise<void>((resolve) => (accept = resolve));
      const startRun = agent.startRun.bind(agent);
      vi.spyOn(agent, "startRun").mockImplementation((request, listener) => {
        const slow = startRun(request, listener);
        return {
          ...slow,
          respond: async (...answer) => {
            await accepted;
            await slow.respond(...answer);
          },
        };
      });
      const { run, recorder } = start();
      const turn = await agent.turn();
      const answer = turn.ask(commandApproval());
      await recorder.approval();
      return { run, recorder, answer };
    };

    /** The machine says in the end that this answer counted. */
    const expectNews = async (recorder: RunRecorder) => {
      await laptop.agent("scripted").status();
      expect(recorder.of("approval_closed")).toEqual([]);
      accept();
      await recorder.until(() => recorder.of("approval_closed")[0]);
      expect(recorder.of("approval_closed")).toEqual([
        {
          type: "approval_closed",
          approvalId: "a1",
          response: { optionId: "yes" },
        },
      ]);
    };

    it("hears of it after a reconnect", async () => {
      await connect();
      const { run, recorder, answer } = await startSlowly();
      const response = run.respond("a1", { optionId: "yes" });
      const lost = expect(response).rejects.toMatchObject({
        code: "connection_lost",
      });
      await laptop.agent("scripted").status(); // The answer has arrived there.
      await interrupt();
      await lost;
      await reconnect();
      await expectNews(recorder);
      expect(await answer).toEqual({ optionId: "yes" });
    });

    it("hears of it after it gave the answer up", async () => {
      await connect({ callMs: 100 });
      const { run, recorder } = await startSlowly();
      await expect(
        run.respond("a1", { optionId: "yes" }),
      ).rejects.toMatchObject({ code: "connection_lost" });
      await expectNews(recorder);
    });
  });

  describe("when the program on the machine was restarted", () => {
    const restart = async () => {
      await laptop.host.close();
      await laptop.offline();
      laptop.start([agent]);
      await laptop.online();
    };

    it("follows a run that went on without the program", async () => {
      await connect();
      const { recorder } = start();
      const turn = await agent.turn();
      turn.write("Still");
      await written(recorder, "Still");
      // Like an agent with a server of its own.
      vi.spyOn(agent, "close").mockResolvedValueOnce();
      await restart();
      expect(recorder.of("finished")).toEqual([]);

      await waitFor(() => expect(agent.recovered).toHaveLength(1));
      turn.finish("Still here.");
      expect(await recorder.result()).toEqual({
        status: "completed",
        text: "Still here.",
      });
      expect(agent.started).toHaveLength(1);
    });

    it("says so when the agent ended with it", async () => {
      await connect();
      const { recorder } = start();
      const turn = await agent.turn();
      turn.write("Half");
      await written(recorder, "Half");
      vi.spyOn(agent, "recoverRun").mockImplementationOnce(
        (_request, listener) => {
          // Many agents store only whole answers.
          const result = { status: "interrupted", text: "" } as const;
          queueMicrotask(() => listener({ type: "finished", result }));
          return { cancel: async () => {}, respond: async () => {} };
        },
      );
      await restart();

      expect(await recorder.result()).toMatchObject({
        status: "interrupted",
        text: "Half",
        error: {
          code: "unfinished",
          message: expect.stringContaining("Laptop"),
        },
      });
      expect(agent.started).toHaveLength(1);
    });

    it.each([
      ["a new session", {}],
      ["a copy", { nativeSessionId: "s1", copy: true }],
    ])("does not guess when %s has no ID yet", async (_case, overrides) => {
      await connect();
      agent.addSession({ id: "s1" });
      laptop.network.losesAnswers = true;
      const { recorder } = start(runRequest(overrides));
      await agent.turn();
      await interrupt();
      await laptop.host.close();
      laptop.network.restore();
      laptop.start([agent]);

      expect(await recorder.result()).toMatchObject({
        status: "interrupted",
        error: {
          code: "server_stopped",
          message: expect.stringContaining("may have received"),
        },
      });
      expect(agent.started).toHaveLength(1);
    });
  });

  it("goes on while the server restarts, and is found again", async () => {
    await connect();
    const { recorder, request } = start();
    const turn = await agent.turn();
    turn.write("Before");
    await written(recorder, "Before");
    await lab.restartServer();
    expect(await recorder.result()).toMatchObject({
      status: "interrupted",
      text: "Before",
      error: { code: "server_stopped" },
    });
    turn.write("Before and after");
    await laptop.online();

    const { recorder: joined } = recover(request, recorder);
    await written(joined, "Before and after");
    turn.finish("Before and after.");
    expect((await joined.result()).text).toBe("Before and after.");
    expect(agent.started).toHaveLength(1);
  });
});
