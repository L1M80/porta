import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { LiveRun } from "../components/thread/LiveRun";
import type { Run } from "../contract";
import { agent, at, run } from "../test/threads";

vi.mock("../api/threads");

const renderRun = (overrides: Partial<Run> = {}) =>
  render(
    <LiveRun
      threadId="th_1"
      run={run("r1", { status: "running", ...overrides })}
      participant={agent("codex")}
      approvals={[]}
      ownChat="/porta/c1"
    />,
    { wrapper: MemoryRouter },
  );

const stopButton = () => screen.queryByRole("button", { name: "Stop" });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("LiveRun", () => {
  it("shows that the agent is stopping", async () => {
    renderRun();
    expect(screen.getByText("is working")).toBeInTheDocument();
    await userEvent.click(stopButton()!);
    expect(threadsApi.cancelRun).toHaveBeenCalledWith("th_1", "r1");
    expect(screen.getByText("is stopping")).toBeInTheDocument();
    expect(stopButton()).toBeNull();
  });

  it("shows it as well when another device has stopped the agent", () => {
    renderRun({ stopRequestedAt: at(3) });
    expect(screen.getByText("is stopping")).toBeInTheDocument();
    expect(stopButton()).toBeNull();
  });

  it("says what the agent waits for, and leads there", () => {
    const hint = "Codex is still working in this session.";
    const { unmount } = renderRun({ status: "queued", hint });
    expect(screen.getByText("is waiting")).toBeInTheDocument();
    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open its own chat" }),
    ).toHaveAttribute("href", "/porta/c1");
    unmount();

    // It has the message, and answers in another window.
    renderRun({ hint: "Codex answers there.", nativeTurnId: "turn-1" });
    expect(screen.getByText("is working")).toBeInTheDocument();
    expect(screen.getByText("Codex answers there.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("does not promise a start while the agent has another message", () => {
    renderRun({ status: "queued" });
    expect(screen.getByText("answers this next")).toBeInTheDocument();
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
