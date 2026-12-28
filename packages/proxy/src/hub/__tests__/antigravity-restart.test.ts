/** What a thread says when Antigravity or Porta stops in the middle of a turn. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AntigravityHarness } from "../../adapters/antigravity/__tests__/harness.js";
import { discovery } from "../../routing.js";
import { HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";

let porta: AntigravityHarness;
let lab: HubLab;
let thread: ThreadUnderTest;

const startHub = async () => (await lab.start({ local: [porta.adapter] })).hub;

/** Porta next to Antigravity, and a thread with it. */
async function open(
  timing?: Parameters<typeof AntigravityHarness.create>[0],
): Promise<void> {
  porta = await AntigravityHarness.create(timing);
  lab = new HubLab();
  const hub = await startHub();
  const agent = { environmentId: "local", adapterId: "antigravity" };
  const { thread: created } = await hub.create({
    agents: [{ ...agent, cwd: porta.cwd }],
  });
  thread = new ThreadUnderTest(hub, created.id);
}

afterEach(async () => {
  lab.dispose();
  await porta.dispose();
});

async function restartPorta(): Promise<void> {
  thread.hub.stop();
  await porta.restart();
  thread = new ThreadUnderTest(await startHub(), thread.id);
}

/** As if somebody opened the thread again and again. */
async function openOften(): Promise<void> {
  for (let times = 0; times < 3; times++) {
    await thread.hub.refresh(thread.id);
    await thread.settled();
  }
}

/** Antigravity is still writing when this resolves. */
async function askToCleanUp(): Promise<void> {
  porta.next({ kind: "hang", partial: "I deleted half of" });
  thread.post("Clean up");
  await thread.waitFor(() =>
    expect(thread.snapshot.drafts[0]?.text).toBe("I deleted half of"),
  );
}

/** What Antigravity can only tell when it is there. */
function expectUnfinished(): void {
  expect(thread.runs).toMatchObject([
    { status: "interrupted", error: { code: "unfinished" } },
  ]);
  expect(thread.transcript).toEqual([
    "You: Clean up",
    "Antigravity: I deleted half of",
  ]);
  expect(porta.prompts()).toHaveLength(1);
}

describe("when Porta is up before Antigravity", () => {
  beforeEach(() => open());

  it("asks how the turn ended as soon as it can", async () => {
    await askToCleanUp();
    await porta.server.stop();
    await restartPorta();
    await openOften();
    expect(thread.runs).toMatchObject([
      {
        status: "interrupted",
        error: {
          message:
            "Porta could not ask Antigravity how this turn ended. Check what it did before you try again.",
        },
      },
    ]);

    await porta.server.start();
    await openOften();
    expectUnfinished();
  });

  /** Returns the ID of a request that Antigravity still waits for. */
  async function loseRequest(): Promise<string> {
    porta.next({
      kind: "ask_command",
      command: "rm -rf dist",
      allowed: "Removed it.",
      denied: "Left it.",
    });
    thread.post("Clean up");
    await thread.waitFor(() =>
      expect(thread.snapshot.approvals).toHaveLength(1),
    );
    const [{ id }] = thread.snapshot.approvals;

    // It runs all the time, but the first look does not find it.
    const servers = porta.servers.splice(0);
    discovery.invalidate();
    await restartPorta();
    await thread.settled();
    expect(thread.snapshot.approvals).toMatchObject([{ status: "expired" }]);
    porta.servers.push(...servers);
    return id;
  }

  it("still passes on an answer that Antigravity waits for", async () => {
    const id = await loseRequest();
    await thread.hub.refresh(thread.id);
    await thread.waitFor(() =>
      expect(thread.snapshot.approvals).toMatchObject([
        { id, status: "pending" },
      ]),
    );
    await thread.hub.respond(thread.id, id, { optionId: "allow" });
    await thread.settled();
    expect(thread.transcript.at(-1)).toBe("Antigravity: Removed it.");
    expect(porta.prompts()).toHaveLength(1);
  });

  it("shows that request again before it sends the next message", async () => {
    const id = await loseRequest();
    porta.next({ kind: "reply", text: "Here I am." });
    thread.post("Are you there?");
    await thread.waitFor(() =>
      expect(thread.snapshot.approvals).toMatchObject([
        { id, status: "pending" },
      ]),
    );
    expect(porta.prompts()).toHaveLength(1);
    await thread.hub.respond(thread.id, id, { optionId: "allow" });
    await thread.settled();
    expect(thread.transcript).toEqual([
      "You: Clean up",
      "You: Are you there?",
      "Antigravity: Removed it.",
      "Antigravity: Here I am.",
    ]);
  });
});

describe("when Antigravity is closed in the middle of a turn", () => {
  beforeEach(() => open({ timing: { lostMs: 400 } }));

  it("asks how the turn ended once it is back", async () => {
    await askToCleanUp();
    await porta.server.stop();
    await openOften();
    expect(thread.runs).toMatchObject([
      { status: "interrupted", error: { code: "connection_lost" } },
    ]);
    const { seq } = thread.snapshot;
    await openOften();
    expect(thread.snapshot.seq).toBe(seq);

    await porta.server.start();
    await openOften();
    expectUnfinished();
  });
});

describe("when Antigravity does not confirm a stop", () => {
  beforeEach(() => open({ timing: { cancelMs: 100 } }));

  it("tells it to stop once more, but not over and over", async () => {
    porta.server.intercept = (method) =>
      method === "CancelCascadeInvocation" ? {} : undefined;
    await askToCleanUp();
    await thread.hub.cancelRun(thread.id, thread.runs[0].id);
    await openOften();
    const { seq } = thread.snapshot;
    await openOften();
    expect(thread.snapshot.seq).toBe(seq);
    expect(thread.runs).toMatchObject([
      { status: "interrupted", error: { code: "stop_unconfirmed" } },
    ]);

    // After it was away, it can have stopped.
    porta.server.intercept = undefined;
    await porta.server.stop();
    await openOften();
    await porta.server.start();
    await openOften();
    expect(thread.runs).toMatchObject([{ status: "canceled" }]);
  });
});
