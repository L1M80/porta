import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { RunOutcome } from "../components/thread/RunOutcome";
import type { Run, RunErrorCode } from "../contract";
import { run } from "../test/threads";

vi.mock("../api/threads");

function renderOutcome(overrides: Partial<Run>, canCopy = true) {
  render(
    <RunOutcome
      threadId="th_1"
      run={run("r1", overrides)}
      name="Codex"
      canRetry
      canCopy={canCopy}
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
  it("offers a copy only while the session is in use elsewhere", async () => {
    renderOutcome(failed("session_busy", "Codex is still working."));

    await userEvent.click(button("Continue in a copy")!);
    expect(threadsApi.retryRun).toHaveBeenLastCalledWith("th_1", "r1", true);
    await userEvent.click(button("Ask again")!);
    expect(threadsApi.retryRun).toHaveBeenLastCalledWith("th_1", "r1", false);
  });

  it("does not offer a copy where the agent cannot make one", () => {
    renderOutcome(failed("session_busy", "It is busy."), false);
    expect(button("Continue in a copy")).toBeNull();
    expect(button("Ask again")).toBeInTheDocument();
  });

  it("leads to the chat where the agent waits for the human", () => {
    renderOutcome(failed("session_busy", "It waits for you there."), false);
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
    expect(button("Continue in a copy")).toBeNull();
  });

  it("does not call a turn that the human stopped a failure", () => {
    renderOutcome({ status: "canceled" });
    expect(screen.getByText("You stopped Codex.")).toBeInTheDocument();
    expect(button("Ask again")).toBeInTheDocument();
  });

  it("says nothing about an ordinary answer", () => {
    renderOutcome({ status: "completed", replyId: "m2" });
    expect(document.querySelector(".run-outcome")).toBeNull();
  });
});
