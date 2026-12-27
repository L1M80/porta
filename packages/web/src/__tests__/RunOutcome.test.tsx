import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { RunOutcome } from "../components/thread/RunOutcome";
import type { Run, RunErrorCode } from "../contract";
import { run } from "../test/threads";

vi.mock("../api/threads");

function renderOutcome(overrides: Partial<Run>) {
  render(
    <RunOutcome
      threadId="th_1"
      run={run("r1", overrides)}
      name="Codex"
      canRetry
      ownChat="/porta/c1"
    />,
    { wrapper: MemoryRouter },
  );
}

const failed = (code: RunErrorCode, message: string): Partial<Run> => ({
  status: "failed",
  error: { code, message },
});
const button = (name: string) => screen.queryByRole("button", { name });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("RunOutcome", () => {
  it("asks the agent again", async () => {
    renderOutcome(failed("agent_error", "Overloaded"));
    await userEvent.click(button("Ask again")!);
    expect(threadsApi.retryRun).toHaveBeenLastCalledWith("th_1", "r1");
  });

  it("leads to the chat where the agent waits for the human", () => {
    renderOutcome(failed("session_busy", "It waits for you there."));
    expect(
      screen.getByRole("link", { name: "Open its own chat" }),
    ).toHaveAttribute("href", "/porta/c1");
  });

  it("says how to go on when the session is gone", () => {
    renderOutcome(failed("session_not_found", "Codex does not have it."));
    expect(screen.queryByRole("link")).toBeNull();
    expect(
      screen.getByText(
        "Codex does not have it. To go on, remove Codex from this thread and invite it again.",
      ),
    ).toBeInTheDocument();
  });

  it("does not call a turn that the human stopped a failure", () => {
    renderOutcome({ status: "canceled" });
    expect(screen.getByText("You stopped Codex.")).toBeInTheDocument();
    expect(button("Ask again")).toBeInTheDocument();
  });

  it.each([
    ["Porta did not ask at all", undefined],
    ["the human stopped the agent", "2026-01-01T10:02:00.000Z"],
  ])("tells whether %s", (_case, startedAt) => {
    const notice = "Codex has finished this after all.";
    renderOutcome({ status: "canceled", startedAt, notice });
    expect(screen.getByText(notice)).toBeInTheDocument();
    const stopped = screen.queryByText("You stopped Codex.");
    expect(stopped !== null).toBe(startedAt !== undefined);
  });

  it("says nothing about an ordinary answer", () => {
    renderOutcome({ status: "completed", replyId: "m2" });
    expect(document.querySelector(".run-outcome")).toBeNull();
  });
});
