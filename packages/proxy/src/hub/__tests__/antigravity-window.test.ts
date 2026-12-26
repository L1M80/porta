/**
 * A thread with Antigravity while the human also uses the conversation in the
 * Antigravity window. What they write there is between the two of them.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AntigravityHarness } from "../../adapters/antigravity/__tests__/harness.js";
import {
  STATUS,
  type FakeConversation,
} from "../../testing/fake-language-server.js";
import { HubLab, ThreadUnderTest } from "../../testing/hub-harness.js";
import { ScriptedAdapter } from "../../testing/scripted-adapter.js";
import type { ThreadHub } from "../thread-hub.js";

let porta: AntigravityHarness;
let lab: HubLab;
let hub: ThreadHub;
let codex: ScriptedAdapter;
let thread: ThreadUnderTest;

/** Porta next to Antigravity, and a thread with it and Codex. */
async function open(
  timing?: Parameters<typeof AntigravityHarness.create>[0],
): Promise<void> {
  porta = await AntigravityHarness.create(timing);
  lab = new HubLab();
  codex = new ScriptedAdapter({ id: "codex", name: "Codex" });
  codex.script = () => "I see.";
  ({ hub } = await lab.start({ local: [porta.adapter, codex] }));
  const { thread: created } = await hub.create({
    agents: ["antigravity", "codex"].map((adapterId) => ({
      environmentId: "local",
      adapterId,
      cwd: porta.cwd,
    })),
  });
  thread = new ThreadUnderTest(hub, created.id);
}

const conversation = (): FakeConversation =>
  [...porta.server.conversations.values()][0];

/** The human takes everything back in the window, and writes something else. */
function startOver(text: string): void {
  porta.server.undo(conversation().id, 0);
  porta.server.write(conversation().id, text);
}

afterEach(async () => {
  lab.dispose();
  await porta.dispose();
});

describe("what the human writes in the window", () => {
  beforeEach(() => open());

  it("is not shared when it takes the place of a message of the thread", async () => {
    porta.next({ kind: "fail", message: "The model is overloaded" });
    await thread.ask("Review the design", {
      to: [thread.participant("antigravity")],
    });
    expect(thread.runs[0].status).toBe("failed");

    porta.next({ kind: "reply", text: "A private answer." });
    startOver("Something private");
    await vi.waitFor(async () => {
      await hub.refresh(thread.id);
      expect(thread.transcript.join("\n")).toContain("A private answer.");
    });
    expect(thread.runs[0].status).toBe("failed");
    for (const message of thread.snapshot.messages) {
      if (message.text.includes("rivate")) expect(message.audience).toEqual([]);
    }

    await thread.ask("What do you think?", {
      to: [thread.participant("codex")],
    });
    expect(codex.prompts).toHaveLength(1);
    expect(codex.prompts[0]).not.toContain("rivate");
  });

  it("is not shared when it gets there before the message of the thread", async () => {
    let writeIt = () => {};
    porta.server.intercept = (method, { cascadeId, items }) => {
      if (method !== "SendUserCascadeMessage") return undefined;
      porta.server.write(cascadeId, "Something private");
      writeIt = () => porta.server.write(cascadeId, items[0].text);
      return {};
    };
    porta.next({ kind: "reply", text: "A private answer." });
    porta.next({ kind: "reply", text: "The design is fine." });
    thread.post("Review the design", {
      to: [thread.participant("antigravity")],
    });
    await vi.waitFor(() =>
      expect(conversation()?.steps.at(-1)?.plannerResponse).toMatchObject({
        modifiedResponse: "A private answer.",
      }),
    );
    // Porta looks for its own message much shorter than that.
    await new Promise((resolve) => setTimeout(resolve, 250));
    writeIt();
    await thread.settled();
    expect(thread.runs[0].status).toBe("completed");
    expect(thread.transcript.join("\n")).toContain("The design is fine.");

    await thread.ask("What do you think?", {
      to: [thread.participant("codex")],
    });
    expect(codex.prompts[0]).toContain("The design is fine.");
    expect(codex.prompts[0]).not.toContain("rivate");
  });
});

describe("a request that the thread still shows", () => {
  // Porta looks so rarely that it does not notice by itself.
  beforeEach(() =>
    open({ timing: { activeMs: 300, heartbeatMs: 300, minActiveMs: 0 } }),
  );

  it("does not allow what Antigravity asks for by now", async () => {
    const ask = (command: string) =>
      ({
        kind: "ask_command",
        command,
        allowed: `Did ${command}.`,
        denied: `Did not ${command}.`,
      }) as const;
    porta.next(ask("make"));
    thread.post("Build it", { to: [thread.participant("antigravity")] });
    await thread.waitFor(() =>
      expect(thread.snapshot.approvals).toHaveLength(1),
    );
    const [approval] = thread.snapshot.approvals;
    expect(approval.request.subject).toBe("make");

    porta.next(ask("rm -r build"));
    startOver("Clean up");
    await vi.waitFor(() =>
      expect(conversation().steps.at(-1)?.status).toBe(STATUS.waiting),
    );
    await expect(
      hub.respond(thread.id, approval.id, { optionId: "allow" }),
    ).rejects.toThrow("not open any more");

    await thread.settled();
    expect(porta.server.bodiesOf("HandleCascadeUserInteraction")).toEqual([]);
    expect(conversation().steps.at(-1)).toMatchObject({
      status: STATUS.waiting,
      runCommand: { proposedCommandLine: "rm -r build" },
    });
    expect(thread.snapshot.approvals).toMatchObject([
      { status: "expired", request: { subject: "make" } },
    ]);
  });
});
