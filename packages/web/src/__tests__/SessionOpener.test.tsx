import { StrictMode } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { SessionOpener } from "../components/SessionOpener";
import type { ThreadSummary } from "../contract";
import type { AgentDirectory } from "../hooks/useAgentDirectory";
import { at, environment } from "../test/threads";

vi.mock("../api/threads");

const create = vi.mocked(threadsApi.create);
const created = { thread: { id: "th_1" } as ThreadSummary, created: true };
const session = {
  environmentId: "local",
  adapterId: "codex",
  nativeSessionId: "s-1",
};
const directory: AgentDirectory = {
  threads: [],
  environments: [environment()],
  sessions: [
    {
      ...session,
      title: "Speed up the login",
      project: { name: "porta", path: "/work/porta" },
      updatedAt: at(1),
      activity: "idle",
    },
  ],
  missing: [],
  workspaces: [],
  refresh: () => {},
};

const onOpened = vi.fn();
const opener = (
  <SessionOpener
    session={session}
    directory={directory}
    onMenuToggle={() => {}}
    onOpened={onOpened}
  />
);

beforeEach(() => {
  vi.resetAllMocks();
});

describe("SessionOpener", () => {
  it("opens the session as a thread, once", async () => {
    create.mockResolvedValue(created);
    render(<StrictMode>{opener}</StrictMode>);
    await vi.waitFor(() => expect(onOpened).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith({ agents: [session] });
    expect(onOpened.mock.calls).toEqual([[created.thread]]);
  });

  it("names the session, so that nothing moves when the thread comes", () => {
    create.mockReturnValue(new Promise(() => {}));
    render(opener);
    const header = document.querySelector(".main-header");
    expect(header).toHaveTextContent("Speed up the logincodex porta");
  });

  it("says why it cannot be opened, and tries again", async () => {
    create.mockRejectedValueOnce(new Error("Codex has no session s-1."));
    create.mockResolvedValue(created);
    render(opener);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Codex has no session s-1.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onOpened.mock.calls).toEqual([[created.thread]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
