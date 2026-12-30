import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunRequest, RunTools } from "../../adapters/types.js";
import { RunRecorder } from "../../testing/adapter-contract.js";
import type { HostTiming } from "../environment-host.js";
import { MAX_FRAME_BYTES } from "../link-protocol.js";
import type { LinkServerTiming } from "../link-server.js";
import {
  DrivenAgent,
  LinkLab,
  runRequest,
  waitFor,
  type Machine,
} from "./link-lab.js";

const definitions: RunTools["definitions"] = [
  {
    name: "look_up",
    description: 'Finds a note.\nNeeds its "title".',
    inputSchema: {
      type: "object",
      properties: { title: { type: "string" } },
      required: ["title"],
    },
    readOnly: true,
  },
  { name: "save", description: "", inputSchema: {} },
];

const toolsWith = (call: RunTools["call"]) => ({
  definitions,
  call: vi.fn(call),
});

describe("the tools of a run on another machine", () => {
  let lab: LinkLab;
  let laptop: Machine;
  let agent: DrivenAgent;
  let turns: number;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.useRealTimers();
    await lab.close();
    vi.restoreAllMocks();
  });

  const connect = async (timing?: Partial<LinkServerTiming & HostTiming>) => {
    lab = await LinkLab.open(timing);
    agent = new DrivenAgent();
    laptop = await lab.connectMachine("Laptop", [agent], timing);
    turns = 0;
  };

  /** A turn that has begun. Its agent uses the tools with `use`. */
  const start = async (tools?: RunTools, request = runRequest()) => {
    const recorder = new RunRecorder();
    const run = laptop
      .agent("scripted")
      .startRun(request, recorder.listener, tools);
    const turn = await agent.turn(++turns);
    await recorder.until(() => recorder.of("accepted")[0]);
    const use = (name: string, input: unknown = {}) =>
      turn.tools!.call(name, input);
    return { run, recorder, request, turn, use };
  };

  const interrupt = async () => {
    laptop.network.cut();
    await laptop.offline();
  };

  const reconnect = async () => {
    laptop.network.restore();
    await laptop.online();
    await caughtUp();
  };

  /** The machine has everything that was sent to it before. */
  const caughtUp = () => laptop.agent("scripted").status();

  /** What the server does with a run that it lost. */
  const lookUp = async ({ runId, promptId }: RunRequest) => {
    const recorder = new RunRecorder();
    laptop.agent("scripted").recoverRun({ runId, promptId }, recorder.listener);
    await caughtUp();
    return recorder;
  };

  it("work there as they do here", async () => {
    await connect();
    const tools = toolsWith(async (name) => `Did "${name}". 日本語 🚀\n`);
    const { turn, use } = await start(tools);
    expect(turn.tools!.definitions).toEqual(definitions);
    const inputs = [{ title: "日本語", deep: [{ a: null }] }, null, "text"];
    for (const input of inputs)
      expect(await use("look_up", input)).toBe('Did "look_up". 日本語 🚀\n');
    expect(tools.call.mock.calls).toEqual(
      inputs.map((input) => ["look_up", input]),
    );
  });

  it("give every call its own answer, in whatever order they come", async () => {
    await connect();
    const answers = new Map<unknown, (text: string) => void>();
    const { use } = await start(
      toolsWith(
        (_name, input) => new Promise((resolve) => answers.set(input, resolve)),
      ),
    );
    const [first, second] = [use("save", "a"), use("save", "b")];
    await waitFor(() => expect(answers.size).toBe(2));
    answers.get("b")!("B");
    expect(await second).toBe("B");
    answers.get("a")!("A");
    expect(await first).toBe("A");
  });

  it("tell the agent what went wrong, and go on", async () => {
    await connect();
    const tools = toolsWith(async () => "Saved.");
    const { use } = await start(tools);
    tools.call.mockRejectedValueOnce(new Error("There is no such note."));
    await expect(use("look_up")).rejects.toThrow("There is no such note.");
    tools.call.mockImplementationOnce(() => {
      throw new Error("It broke.");
    });
    await expect(use("look_up")).rejects.toThrow("It broke.");
    expect(await use("save")).toBe("Saved.");
    expect(laptop.network.attempts).toHaveLength(1);
  });

  it("refuse what does not fit into a message, and go on", async () => {
    await connect();
    const tooMuch = "x".repeat(MAX_FRAME_BYTES);
    const tools = toolsWith(async () => tooMuch);
    const { use } = await start(tools);
    await expect(use("save", tooMuch)).rejects.toThrow("too large to send");
    expect(tools.call).not.toHaveBeenCalled();
    await expect(use("look_up")).rejects.toThrow("answer of this tool is too");
    tools.call.mockResolvedValueOnce("Small.");
    expect(await use("look_up")).toBe("Small.");
    expect(laptop.network.attempts).toHaveLength(1);
  });

  it("do not keep an agent waiting forever, and ignore a late answer", async () => {
    await connect({ toolMs: 20 });
    let answer!: (text: string) => void;
    const tools = toolsWith(() => new Promise((resolve) => (answer = resolve)));
    const { use, turn, recorder } = await start(tools);
    await expect(use("save")).rejects.toThrow(
      "timed out. Tool result unknown.",
    );
    await waitFor(() => expect(tools.call).toHaveBeenCalledOnce());
    answer("Saved.");
    await caughtUp();
    turn.finish("Done.");
    expect((await recorder.result()).text).toBe("Done.");
    expect(laptop.network.attempts).toHaveLength(1);
  });

  describe("belong to one run", () => {
    it("and never to another one on the same machine", async () => {
      await connect();
      const first = await start(toolsWith(async () => "first"));
      const second = await start(toolsWith(async () => "second"));
      const without = await start();
      expect(without.turn.tools).toBeUndefined();
      expect(await second.use("save")).toBe("second");
      expect(await first.use("save")).toBe("first");
    });

    it("and end with it, even when the next one has the same ID", async () => {
      await connect();
      const request = runRequest();
      const tools = toolsWith(async () => "before");
      const { use, turn, recorder } = await start(tools, request);
      turn.finish("Done.");
      await recorder.result();
      await expect(use("save")).rejects.toThrow("any more");

      // Porta does this when the agent was busy at first.
      const next = await start(
        toolsWith(async () => "after"),
        request,
      );
      await expect(use("save")).rejects.toThrow("any more");
      expect(await next.use("save")).toBe("after");
      expect(tools.call).not.toHaveBeenCalled();
    });
  });

  it("are gone once the human stops the run, even if the agent goes on", async () => {
    await connect();
    const startRun = agent.startRun.bind(agent);
    vi.spyOn(agent, "startRun").mockImplementation((...args) => ({
      ...startRun(...args),
      cancel: async () => {},
    }));
    const tools = toolsWith(async () => "Saved.");
    const { run, use, turn } = await start(tools);
    await run.cancel();
    expect(turn.signal.aborted).toBe(false);
    await expect(use("save")).rejects.toThrow("cannot use this tool");
    expect(tools.call).not.toHaveBeenCalled();
  });

  describe("when the connection breaks", () => {
    it("fail at once, are never used twice, and come back with it", async () => {
      await connect();
      const tools = toolsWith(() => new Promise(() => {}));
      const { use } = await start(tools);
      const lost = expect(use("save", 1)).rejects.toThrow(
        "lost. Tool result unknown.",
      );
      await waitFor(() => expect(tools.call).toHaveBeenCalledOnce());
      await interrupt();
      await lost;
      await expect(use("save", 2)).rejects.toThrow("out of reach");

      await reconnect();
      tools.call.mockResolvedValue("Saved.");
      expect(await use("save", 3)).toBe("Saved.");
      expect(tools.call.mock.calls.map(([, input]) => input)).toEqual([1, 3]);
    });

    it("never mix up the calls of a program and the next one", async () => {
      await connect();
      const answers: ((text: string) => void)[] = [];
      const tools = toolsWith(
        () => new Promise((resolve) => answers.push(resolve)),
      );
      const { use } = await start(tools);
      const lost = expect(use("save")).rejects.toThrow("was lost");
      await waitFor(() => expect(answers).toHaveLength(1));
      await laptop.host.close();
      await lost;
      await laptop.offline();

      laptop.start([agent]); // It counts its calls from the start again.
      await laptop.online();
      const other = (await start(tools)).use("look_up");
      await waitFor(() => expect(answers).toHaveLength(2));
      answers[0]("For the first run.");
      await caughtUp();
      answers[1]("For the second run.");
      expect(await other).toBe("For the second run.");
      await expect(use("save")).rejects.toThrow("cannot use this tool");
    });
  });

  describe("do not come back with a run that Porta looks up", () => {
    it.each([
      ["after a restart of the server", {}, () => lab.restartServer()],
      ["that it had given up", { graceMs: 20 }, interrupt],
    ])("%s", async (_case, timing, lose) => {
      await connect(timing);
      const tools = toolsWith(async () => "Saved.");
      const { use, turn, recorder, request } = await start(tools);
      await lose();
      expect((await recorder.result()).status).toBe("interrupted");
      await reconnect();
      // Nobody follows it yet.
      await expect(use("save")).rejects.toThrow("out of reach");

      const joined = await lookUp(request);
      await expect(use("save")).rejects.toThrow("any more");
      expect(tools.call).not.toHaveBeenCalled();
      turn.finish("Still here.");
      expect((await joined.result()).text).toBe("Still here.");
    });

    it("because this machine slept for days", async () => {
      await connect();
      const tools = toolsWith(async () => "Saved.");
      const { use, turn, recorder } = await start(tools);
      vi.useFakeTimers({
        toFake: ["Date"],
        now: Date.now() + 2 * 24 * 60 * 60_000,
      });
      await interrupt();
      await reconnect();
      await expect(use("save")).rejects.toThrow("any more");
      expect(tools.call).not.toHaveBeenCalled();
      turn.finish("Still here.");
      expect((await recorder.result()).text).toBe("Still here.");
    });
  });
});
