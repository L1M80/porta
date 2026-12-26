import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
    />,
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
