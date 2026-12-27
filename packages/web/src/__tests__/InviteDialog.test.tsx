import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { InviteDialog } from "../components/thread/InviteDialog";
import type { AgentDirectory } from "../hooks/useAgentDirectory";
import { fromSnapshot } from "../transforms/threadState";
import { agent, at, environment, message, snapshot } from "../test/threads";

vi.mock("../api/threads");

const invite = vi.mocked(threadsApi.invite);
const invited = agent("claude");

beforeEach(() => {
  vi.resetAllMocks();
  invite.mockResolvedValue({ participant: invited });
});

const session = (
  nativeSessionId: string,
  project: string,
  threadId?: string,
) => ({
  environmentId: "local",
  adapterId: "claude",
  nativeSessionId,
  title: nativeSessionId,
  project: { name: project, path: `/work/${project}` },
  updatedAt: at(1),
  activity: "idle" as const,
  threadId,
});

const directory: AgentDirectory = {
  threads: [],
  environments: [environment()],
  sessions: [
    session("review", "porta"),
    session("notes", "website"),
    session("taken", "porta", "th_2"),
  ],
  missing: [],
  workspaces: [],
  refresh: () => {},
};

describe("InviteDialog", () => {
  const onInvited = vi.fn();

  function open(
    more: Partial<AgentDirectory> = {},
    thread = snapshot().thread,
  ) {
    const state = fromSnapshot(
      snapshot({
        thread,
        messages: [
          message("Where do we cache?", 1),
          message("In the store.", 2, { authorId: "codex" }),
        ],
      }),
    );
    const dialog = (directory: AgentDirectory) => (
      <InviteDialog
        state={state}
        directory={directory}
        onLoadOlder={() => {}}
        onInvited={onInvited}
        onClose={() => {}}
      />
    );
    const { rerender, unmount } = render(dialog({ ...directory, ...more }));
    return {
      unmount,
      change: (next: Partial<AgentDirectory>) =>
        rerender(dialog({ ...directory, ...next })),
    };
  }
  const chooseAgent = () =>
    userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Agent" }),
      "claude",
    );
  const submit = () =>
    userEvent.click(screen.getByRole("button", { name: "Invite" }));

  it("says how to switch on more agents when there is only Antigravity", () => {
    const [codex] = environment().agents;
    const antigravity = { ...codex, adapterId: "antigravity" };
    const agentsOff = [{ adapterId: "claude-code", name: "Claude Code" }];
    const machineWith = (...agents: (typeof codex)[]) => ({
      environments: [environment({ agents, agentsOff })],
    });
    const { change } = open({ environments: [] });
    const hint = () => screen.queryByText(/PORTA_AGENTS=/);
    expect(hint()).toBeNull();
    change(machineWith(antigravity));
    expect(hint()).toBeVisible();
    change(machineWith(antigravity, codex));
    expect(hint()).toBeNull();
  });

  it("shares no earlier message unless it is told to", async () => {
    open();
    expect(screen.getByRole("button", { name: "Invite" })).toBeDisabled();
    await chooseAgent();
    await submit();

    expect(invite).toHaveBeenCalledWith("th_1", {
      environmentId: "local",
      adapterId: "claude",
      cwd: "/work/porta",
      access: "ask",
      share: { mode: "none" },
    });
    expect(onInvited).toHaveBeenCalledWith(invited);
  });

  it("shares exactly the messages that were ticked", async () => {
    open();
    await chooseAgent();
    await userEvent.click(screen.getByRole("radio", { name: "Selected" }));
    await userEvent.click(
      screen.getByRole("checkbox", { name: /Where do we cache/ }),
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: /In the store/ }),
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: /Where do we cache/ }),
    );
    await submit();

    expect(invite.mock.calls[0][1].share).toEqual({
      mode: "selected",
      messageIds: ["In the store."],
    });
  });

  it("goes on from a session, unless another thread already uses it", async () => {
    open();
    await chooseAgent();
    const sessions = screen.getByRole("combobox", { name: "Session" });
    expect(
      within(sessions)
        .getAllByRole("option")
        .map(({ textContent }) => textContent),
    ).toEqual(["New session", "review", "notes"]);
    await userEvent.selectOptions(sessions, "review");
    await submit();

    const [, body] = invite.mock.calls[0];
    expect(body.nativeSessionId).toBe("review");
    // The session has its own folder.
    expect(body.cwd).toBeUndefined();
  });

  it("offers first what the agent had here before it left", async () => {
    const { thread } = snapshot();
    const [human, codex, claude] = thread.participants;
    const had = (nativeSessionId: string, one = claude) => ({
      ...one,
      leftAt: at(3),
      agent: { ...one.agent!, nativeSessionId },
    });
    open(
      {},
      {
        ...thread,
        participants: [human, had("review", codex), had("notes"), had("gone")],
      },
    );
    await chooseAgent();
    const groups = within(
      screen.getByRole("combobox", { name: "Session" }),
    ).getAllByRole<HTMLOptGroupElement>("group");
    expect(
      groups.map(({ label, textContent }) => [label, textContent]),
    ).toEqual([
      ["From this thread", "notes"],
      ["In porta", "review"],
    ]);
  });

  it("keeps the chosen session while the list goes without it", async () => {
    const { change } = open();
    await chooseAgent();
    const sessions = screen.getByRole("combobox", { name: "Session" });
    await userEvent.selectOptions(sessions, "review");
    // The agent did not answer in time.
    change({ sessions: [session("notes", "website")] });
    expect(sessions).toHaveDisplayValue("review");
    expect(screen.queryByRole("combobox", { name: "Folder" })).toBeNull();
    change({});
    expect(
      within(sessions).getAllByRole("option", { name: "review" }),
    ).toHaveLength(1);
    await submit();
    expect(invite.mock.calls[0][1].nativeSessionId).toBe("review");
  });

  it("offers no access levels for an agent that has none", async () => {
    const { agents, ...machine } = environment();
    const withoutLevels = agents.map((info) => ({
      ...info,
      capabilities: { ...info.capabilities, accessLevels: false },
    }));
    open({ environments: [{ ...machine, agents: withoutLevels }] });
    await chooseAgent();
    const access = screen.getByRole("combobox", { name: "Access" });
    expect(access).toBeDisabled();
    expect(access).toHaveDisplayValue("As set in claude");
  });

  it("changes nothing in the thread view after it was closed", async () => {
    let answer!: (response: { participant: typeof invited }) => void;
    invite.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { unmount } = open();
    await chooseAgent();
    await submit();
    unmount();
    answer({ participant: invited });
    await invite.mock.results[0].value;
    await Promise.resolve();
    expect(onInvited).not.toHaveBeenCalled();
  });

  it("does not send an invitation twice", async () => {
    invite.mockReturnValue(new Promise(() => {}));
    open();
    await chooseAgent();
    await submit();
    await userEvent.click(screen.getByRole("button", { name: "Inviting…" }));
    expect(invite).toHaveBeenCalledTimes(1);
  });

  it("stays open and says why the invitation failed", async () => {
    invite.mockRejectedValue(new Error("The folder does not exist."));
    open();
    await chooseAgent();
    await submit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The folder does not exist.",
    );
    expect(onInvited).not.toHaveBeenCalled();
  });
});
