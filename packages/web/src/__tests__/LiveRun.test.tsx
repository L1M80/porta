import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { LiveRun } from "../components/thread/LiveRun";
import type { Run, ThreadApproval } from "../contract";
import { agent, at, run } from "../test/threads";

vi.mock("../api/threads");

type Props = Partial<ComponentProps<typeof LiveRun>>;

const renderRun = (overrides: Partial<Run> = {}, props: Props = {}) =>
  render(
    <LiveRun
      threadId="th_1"
      run={run("r1", { status: "running", ...overrides })}
      participant={agent("codex")}
      state="Thinking…"
      approvals={[]}
      ownChat="/porta/c1"
      isShared
      isOneOfMany
      {...props}
    />,
    { wrapper: MemoryRouter },
  );

const stopButton = () => screen.queryByRole("button", { name: "Stop" });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("LiveRun", () => {
  it("keeps the first public update above tool activity without duplicating it", async () => {
    const acknowledgement = "Checking without the GUI.";
    const steps = ["one", "two", "three", "four"].map((id) => ({
      id,
      runId: "r1",
      item: { kind: "command", command: id, status: "done" } as const,
    }));
    renderRun(
      { role: "driver", acknowledgement },
      {
        activity: [
          {
            id: "status",
            runId: "r1",
            item: {
              kind: "agent_message",
              text: acknowledgement,
              status: "done",
            },
          },
          ...steps,
        ],
      },
    );
    expect(screen.getByText(acknowledgement)).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Show 1 earlier step" }),
    );
    expect(screen.getAllByText(acknowledgement)).toHaveLength(1);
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

  it("shows a request in place of the step that waits for it", async () => {
    const step = (id: string, status: "done" | "waiting", command: string) => ({
      id,
      runId: "r1",
      item: { kind: "command", status, command } as const,
    });
    const approval: ThreadApproval = {
      id: "a1",
      runId: "r1",
      participantId: "codex",
      status: "pending",
      requestedAt: at(1),
      request: {
        id: "native-1",
        kind: "command",
        title: "Run this command?",
        subject: "make deploy",
        options: [
          { id: "deny", intent: "deny", label: "Reject" },
          { id: "allow", intent: "allow", label: "Approve" },
        ],
      },
    };
    const activity = [
      step("1", "done", "make"),
      step("2", "waiting", "make deploy"),
    ];
    const { unmount } = renderRun({}, { activity, approvals: [approval] });
    expect(screen.getByText("make")).toBeInTheDocument();
    expect(screen.getAllByText("make deploy")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(threadsApi.respond).toHaveBeenCalledExactlyOnceWith("th_1", "a1", {
      optionId: "allow",
    });
    unmount();

    // Porta has heard of the step, but not yet of the request.
    renderRun({}, { activity });
    expect(screen.getByText("make deploy")).toBeInTheDocument();
  });

  it("shows the last steps, and keeps those that the reader has opened", async () => {
    const steps = ["one", "two", "three", "four", "five", "six"].map(
      (name, index) => ({
        id: `${index}`,
        runId: "r1",
        item: { kind: "command", command: name, output: `${name}!` } as const,
      }),
    );
    const props = (count: number) => ({
      threadId: "th_1",
      run: run("r1", { status: "running" }),
      participant: agent("codex"),
      state: "Thinking…",
      approvals: [],
      isShared: true,
      isOneOfMany: false,
      activity: steps.slice(0, count),
    });
    const { rerender } = render(<LiveRun {...props(4)} />);
    const button = (name: string | RegExp) =>
      screen.queryByRole("button", { name });
    expect(button("one")).toBeNull();
    rerender(<LiveRun {...props(5)} />);
    expect(button("two")).toBeNull();

    await userEvent.click(button("three")!);
    rerender(<LiveRun {...props(6)} />);
    expect(screen.getByText("three!")).toBeInTheDocument();
    expect(button("two")).toBeNull();
    await userEvent.click(button("Show 2 earlier steps")!);
    expect(button("one")).toBeInTheDocument();
    expect(button(/earlier/)).toBeNull();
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
