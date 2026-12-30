import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { LiveRun } from "../components/thread/LiveRun";
import type { Run, RunActivity } from "../contract";
import { agent, approval, at, run } from "../test/threads";

vi.mock("../api/threads");

type Props = Partial<ComponentProps<typeof LiveRun>>;

/** Shows an agent at work. `change` shows it a moment later. */
function renderRun(overrides: Partial<Run> = {}, props: Props = {}) {
  const live = (more: Props = {}) => (
    <LiveRun
      threadId="th_1"
      run={run("r1", { status: "running", ...overrides })}
      participant={agent("codex")}
      state="Thinking…"
      approvals={[]}
      ownChat="/porta/c1"
      isShared
      isOneOfMany
      isShown={false}
      onShowSteps={() => {}}
      {...props}
      {...more}
    />
  );
  const { rerender, unmount } = render(live(), { wrapper: MemoryRouter });
  return { change: (more: Props) => rerender(live(more)), unmount };
}

type Step = RunActivity["item"];

/** The steps of the agent so far. */
const did = (...items: Step[]): RunActivity[] =>
  items.map((item, index) => ({ id: `${index}`, runId: "r1", item }));
const command = (name: string): Step => ({
  kind: "command",
  command: name,
  status: "done",
});
const said = (text: string, reasoning?: string): Step => ({
  kind: "agent_message",
  text,
  reasoning,
  status: "done",
});

const stopButton = () => screen.queryByRole("button", { name: "Stop" });
const line = () => screen.getByTitle("Show activity");
const dots = () => document.querySelector(".typing-indicator");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("LiveRun", () => {
  it("keeps the first public update without duplicating it, and leaves out the tools", () => {
    const acknowledgement = "Checking without the GUI.";
    const commands = ["one", "two", "three", "four"];
    renderRun(
      { role: "driver", acknowledgement },
      { activity: did(said(acknowledgement), ...commands.map(command)) },
    );
    expect(screen.getByText(acknowledgement)).toBeVisible();
    expect(screen.getAllByText(acknowledgement)).toHaveLength(1);
    for (const name of commands) expect(screen.queryByText(name)).toBeNull();
    expect(line()).toHaveTextContent("5 steps");
  });

  it("does not repeat an update that is a message of its own", () => {
    const acknowledgement = "Checking without the GUI.";
    renderRun(
      { acknowledgement, progressId: "m5" },
      { activity: did(said(acknowledgement), command("one")) },
    );
    expect(screen.queryByText(acknowledgement)).toBeNull();
  });

  it("shows the last public words until there are new ones", () => {
    const acknowledgement = "I will look at the store.";
    const words = () =>
      [...document.querySelectorAll(".message")].map((message) =>
        message.textContent?.trim(),
      );
    const steps = [
      said(acknowledgement),
      command("one"),
      said("The cache is stale.", "They are in a hurry."),
      command("two"),
      said("", "What now?"),
    ];
    const { change } = renderRun(
      { acknowledgement },
      { activity: did(...steps.slice(0, 2)) },
    );
    expect(words()).toEqual([acknowledgement]);
    change({ activity: did(...steps) });
    expect(words()).toEqual([acknowledgement, "The cache is stale."]);
    change({ activity: did(...steps), draft: "It is" });
    expect(words()).toEqual([acknowledgement, "It is"]);

    // It begins like the first one, but it is news.
    const news = `${acknowledgement} Again.`;
    change({ activity: did(...steps, said(news), command("three")) });
    expect(words()).toEqual([acknowledgement, news]);
  });

  it("does not show words that are not for everybody", () => {
    const plan = "First the store, then the cache.";
    const own = { ...said(plan), plan } as Step;
    const { change } = renderRun({}, { activity: did(own, command("one")) });
    expect(document.querySelector(".message")).toBeNull();

    // An agent with an offer that has not decided yet.
    change({ activity: did(said("[pass]"), command("one")) });
    expect(document.querySelector(".message")).toBeNull();
  });

  it("keeps a plan to itself also after its first words", () => {
    const plan = "First the store, then the cache.";
    const own = { ...said(plan), plan } as Step;
    const half = { ...said("The cache"), status: "generating" } as Step;
    renderRun(
      { acknowledgement: "On it." },
      { activity: did(said("On it."), command("one"), own, half) },
    );
    expect(document.querySelectorAll(".message")).toHaveLength(1);
    expect(screen.getByText("On it.")).toBeVisible();
  });

  it("shows no words of an agent that only says how much it wants to speak", () => {
    renderRun({ bid: {} }, { activity: did(said("0.8")) });
    expect(screen.queryByText("0.8")).toBeNull();
    expect(line()).toHaveTextContent("1 step");
  });

  it("shows what the agent does, and that it is stopping", async () => {
    renderRun();
    expect(
      screen.getByRole("region", { name: "codex: Thinking…" }),
    ).toBeVisible();
    await userEvent.click(stopButton()!);
    expect(threadsApi.cancelRun).toHaveBeenCalledWith("th_1", "r1");
    expect(screen.getByText("Stopping…")).toBeInTheDocument();
    expect(stopButton()).toBeNull();
  });

  it("leaves the button to the composer when no other agent works", () => {
    renderRun({}, { isOneOfMany: false });
    expect(stopButton()).toBeNull();
  });

  it("asks for an answer in the conversation, and rests until then", async () => {
    const activity = did(command("make"), {
      kind: "command",
      command: "make deploy",
      status: "waiting",
    });
    const { change } = renderRun({}, { activity });
    expect(screen.queryByText("make deploy")).toBeNull();
    expect(dots()).not.toBeNull();

    change({ approvals: [approval()], state: "Needs your answer" });
    expect(screen.queryByText("make")).toBeNull();
    expect(screen.getAllByText("make deploy")).toHaveLength(1);
    expect(dots()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(threadsApi.respond).toHaveBeenCalledExactlyOnceWith("th_1", "a1", {
      optionId: "allow",
    });
  });

  it("has a single line about its steps, which changes in its place", async () => {
    const onShowSteps = vi.fn();
    const steps = ["one", "two", "three", "four", "five"].map(command);
    const { change } = renderRun({}, { onShowSteps });
    const first = line();
    expect(first).toHaveTextContent(/^Thinking…$/);
    change({ activity: did(steps[0]), state: "Running a command…" });
    expect(first).toHaveTextContent("Running a command…1 step");
    change({ activity: did(...steps) });
    expect(line()).toBe(first);
    expect(first).toHaveTextContent("Thinking…5 steps");
    expect(document.querySelector(".message")).toBeNull();

    await userEvent.click(first);
    expect(onShowSteps).toHaveBeenCalledOnce();
    expect(first).not.toHaveAttribute("aria-current");
    change({ activity: did(...steps), isShown: true });
    expect(first).toHaveAttribute("aria-current", "true");
  });

  it("shows it as well when another device has stopped the agent", () => {
    renderRun({ stopRequestedAt: at(3) });
    expect(screen.getByText("Stopping…")).toBeInTheDocument();
    expect(stopButton()).toBeNull();
  });

  it("says what the agent waits for, and leads there", () => {
    const hint = "Codex is still working in this session.";
    const { unmount } = renderRun(
      { status: "queued", hint },
      { state: "Waiting…" },
    );
    expect(screen.getByText("Waiting…")).toBeInTheDocument();
    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open its own chat" }),
    ).toHaveAttribute("href", "/porta/c1");
    unmount();

    // It has the message, and answers in another window.
    renderRun({ hint: "Codex answers there.", nativeTurnId: "turn-1" });
    expect(screen.getByText("Codex answers there.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("offers it again after a failure", async () => {
    vi.mocked(threadsApi.cancelRun).mockRejectedValueOnce(
      new Error("No reply"),
    );
    renderRun();
    await userEvent.click(stopButton()!);
    expect(await screen.findByRole("alert")).toHaveTextContent("No reply");
    expect(stopButton()).toBeInTheDocument();
  });
});
