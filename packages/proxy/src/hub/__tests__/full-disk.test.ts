/** Threads whose changes cannot be saved for a while. */

import { readdirSync, writeSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gate, HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { picture, upload } from "../../testing/pictures.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

vi.mock("node:fs", async (load) => {
  const fs = await load<typeof import("node:fs")>();
  return { ...fs, writeSync: vi.fn(fs.writeSync) };
});

const realWrite = vi.mocked(writeSync).getMockImplementation()!;

let lab: HubLab;
let hub: ThreadHub;
let codex: ScriptedAdapter;
let claude: ScriptedAdapter;
let thread: ThreadUnderTest;

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  claude = new ScriptedAdapter({ id: "claude", name: "Claude Code" });
  ({ hub } = await lab.start({ local: [codex, claude] }));
  const { thread: created } = await hub.create({
    agents: [
      { environmentId: "local", adapterId: "codex" },
      { environmentId: "local", adapterId: "claude" },
    ],
  });
  thread = new ThreadUnderTest(hub, created.id);
});

afterEach(() => {
  vi.useRealTimers();
  emptyDisk();
  vi.restoreAllMocks();
  lab.dispose();
});

let failed = 0;

/** From now on nothing can be saved, or nothing that contains `text`. */
function fillDisk(text = ""): void {
  failed = 0;
  const write = (descriptor: number, data: Buffer) => {
    if (!data.includes(text)) return realWrite(descriptor, data as never);
    failed += 1;
    throw Object.assign(new Error("ENOSPC: no space left on device, write"), {
      code: "ENOSPC",
    });
  };
  vi.mocked(writeSync).mockImplementation(write as never);
}

const emptyDisk = () =>
  vi.mocked(writeSync).mockImplementation(realWrite as never);

const failures = (count: number) =>
  thread.waitFor(() => expect(failed).toBeGreaterThanOrEqual(count));

describe("while the disk is full", () => {
  it("a message is refused with the reason", () => {
    fillDisk();
    expect(() => thread.post("@codex hello")).toThrow("no space left");
    expect(thread.transcript).toEqual([]);
  });

  it("a thread that cannot be made leaves no pictures behind", async () => {
    const images = upload(picture("plan"));
    codex.addSession({
      id: "s-1",
      turns: [{ prompt: "Look.", images, answer: "A plan." }],
    });
    fillDisk("thread.saved");
    const agents = [
      { environmentId: "local", adapterId: "codex", nativeSessionId: "s-1" },
    ];
    await expect(hub.create({ agents })).rejects.toThrow("no space left");
    expect(readdirSync(join(lab.folder, "threads"))).toEqual([thread.id]);
    expect(hub.list()).toHaveLength(1);
  });

  it("a question waits until it can go out", async () => {
    thread.post("@codex hello");
    fillDisk();
    await failures(3);
    expect(thread.runs).toMatchObject([{ status: "queued" }]);
    expect(codex.started).toEqual([]);

    emptyDisk();
    await thread.settled();
    expect(thread.runs).toMatchObject([{ status: "completed" }]);
    expect(codex.started).toHaveLength(1);
  });

  it("an answer is kept, whatever the human does in the meantime", async () => {
    const slow = gate();
    codex.script = async () => {
      await slow.opened;
      return "A long and expensive answer.";
    };
    thread.post("@codex hello");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    fillDisk();
    slow.open();
    await failures(3);
    expect(thread.runs[0].status).toBe("running");
    await hub.cancelRun(thread.id, thread.runs[0].id);
    await new Promise((resolve) => setTimeout(resolve, 250)); // cancelMs is 200.

    emptyDisk();
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe(
      "Codex: A long and expensive answer.",
    );
    expect(thread.runs[0].status).toBe("completed");
    await thread.ask("@codex go on");
    expect(codex.started).toHaveLength(2);
  });

  it("an agent does not go on unseen", async () => {
    const next = gate();
    codex.script = async ({ ask, signal }) => {
      const stopped = new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject()),
      );
      await next.opened;
      void ask({ id: "r1", kind: "tool", title: "?", options: [] }).catch(
        () => {},
      );
      await stopped;
      return "";
    };
    thread.post("@codex hello");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    fillDisk();
    next.open();
    await failures(2);
    emptyDisk();
    await thread.settled();
    expect(thread.runs[0]).toMatchObject({
      status: "canceled",
      notice: "Porta stopped the agent, because it could not save its work.",
    });
  });

  it("an agent can still be stopped", async () => {
    codex.script = ({ signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject()),
      );
    hub.discuss(thread.id, { action: "start", maxTurns: 5 });
    thread.post("@codex hello");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    fillDisk();
    await hub.cancelRun(thread.id, thread.runs[0].id);
    emptyDisk();
    await thread.settled();
    expect(thread.runs[0].status).toBe("canceled");
  });

  it("an agent works on when only its token count cannot be saved", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const next = gate();
    codex.script = async ({ usage }) => {
      await next.opened;
      usage({ inputTokens: 900, outputTokens: 100, totalTokens: 1_000 });
      return "Done.";
    };
    thread.post("@codex hello");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    vi.advanceTimersByTime(60_000);
    fillDisk('"usage"');
    next.open();
    await failures(2); // The count, and then the answer with it.
    emptyDisk();
    await thread.settled();
    const [run] = thread.runs;
    expect(run).toMatchObject({ status: "completed" });
    expect(run.usage?.totalTokens).toBe(1_000);
    expect(run.notice).toBeUndefined();
  });

  it("Porta can still be stopped", async () => {
    codex.script = ({ usage, signal }) => {
      usage({ inputTokens: 900, outputTokens: 100, totalTokens: 1_000 });
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject()),
      );
    };
    thread.post("@codex hello");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    fillDisk();
    hub.stop();
    expect(failed).toBe(1);
    emptyDisk();
    const again = await lab.start({ local: [codex, claude] });
    expect(again.hub.list()).toHaveLength(1);
  });

  it("Porta starts, but keeps its hands off the threads", async () => {
    const slow = gate();
    codex.script = async () => {
      await slow.opened;
      return "Done.";
    };
    hub.discuss(thread.id, { action: "start", maxTurns: 5 });
    thread.post("@codex first");
    await thread.waitFor(() =>
      expect(thread.runs[0].nativeTurnId).toBeDefined(),
    );
    thread.post("@codex second");
    hub.stop();
    fillDisk("Nothing was sent");
    const again = await lab.start({ local: [codex, claude] });
    expect(() => again.hub.list()).toThrow("no space left");
    await failures(3);

    emptyDisk();
    slow.open();
    const after = new ThreadUnderTest(again.hub, thread.id);
    await after.waitFor(() => again.hub.assertAvailable());
    await after.settled();
    expect(after.runs.map(({ status }) => status)).toEqual([
      "completed",
      "interrupted",
    ]);
    expect(after.snapshot.thread.discussion?.status).toBe("paused");
    expect(codex.started).toHaveLength(1);
  });

  it("a discussion waits, and goes on afterwards", async () => {
    codex.script = () => "@claude your turn.";
    hub.discuss(thread.id, { action: "start", maxTurns: 1 });
    fillDisk('"automatic":true');
    thread.post("@codex begin.");
    await failures(3);
    // Looking for news works on, although the next turn cannot start.
    await hub.refresh(thread.id);
    expect(claude.started).toEqual([]);

    emptyDisk();
    await thread.waitFor(() => expect(claude.started).toHaveLength(1));
    await thread.settled();
    expect(thread.snapshot.thread.discussion).toMatchObject({ turnsUsed: 1 });
  });
});
