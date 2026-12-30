import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentsApi } from "../api/threads";
import { InviteDialog } from "../components/thread/InviteDialog";
import type { AgentDirectory } from "../hooks/useAgentDirectory";
import { fromSnapshot } from "../transforms/threadState";
import { choose, list, offered } from "../test/select";
import { at, environment, message, MODELS, snapshot } from "../test/threads";

vi.mock("../api/threads");

const invite = vi.fn();
const onClose = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(agentsApi.models).mockResolvedValue(MODELS);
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
        directory={directory}
        project={thread.project?.name}
        others={thread.participants.flatMap(({ agent }) => agent ?? [])}
        history={{ state, onLoadOlder: () => {} }}
        onInvite={invite}
        onClose={onClose}
      />
    );
    const { rerender, unmount } = render(dialog({ ...directory, ...more }));
    return {
      unmount,
      change: (next: Partial<AgentDirectory>) =>
        rerender(dialog({ ...directory, ...next })),
    };
  }
  const chooseAgent = () => choose("Agent", "claude");
  const advanced = () =>
    userEvent.click(screen.getByText("Session and history"));
  const submit = () =>
    userEvent.click(screen.getByRole("button", { name: "Invite" }));

  it("invites to the current thread with its context and workspace, without a session decision", async () => {
    open();
    expect(
      screen.getByRole("dialog", { name: "Invite to this thread" }),
    ).toBeVisible();
    expect(screen.getByText("Cache")).toBeVisible();
    expect(screen.getByRole("button", { name: "Invite" })).toBeDisabled();
    await chooseAgent();
    expect(
      screen.getByText("Session and history").closest("details"),
    ).not.toHaveAttribute("open");
    expect(screen.getByText(/not private chats/)).toBeVisible();
    await submit();

    expect(invite).toHaveBeenCalledWith(
      {
        environmentId: "local",
        adapterId: "claude",
        cwd: "/work/porta",
        access: "ask",
      },
      { mode: "thread" },
    );
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("lets the user choose a model reported by the agent without opening advanced options", async () => {
    vi.mocked(agentsApi.models).mockResolvedValue({
      models: [{ id: "opus", name: "Opus 5.6" }],
    });
    open();
    await chooseAgent();
    await choose("Model", "Opus 5.6");
    await submit();
    expect(invite).toHaveBeenCalledWith(
      expect.objectContaining({ model: "opus" }),
      { mode: "thread" },
    );
  });

  it("makes private sharing explicit and resets it on changing agents", async () => {
    open();
    await chooseAgent();
    await advanced();
    expect(
      screen.getByRole("radio", { name: "This thread only" }),
    ).toBeChecked();
    await userEvent.click(
      screen.getByRole("radio", { name: /All, including private/ }),
    );
    await advanced();
    expect(screen.getByText(/Shares all earlier messages/)).toBeVisible();
    await choose("Agent", "codex");
    expect(screen.getByText(/not private chats/)).toBeVisible();
    await advanced();
    await userEvent.click(screen.getByRole("radio", { name: "None" }));
    await submit();
    expect(invite.mock.lastCall![1]).toEqual({ mode: "none" });
  });

  it("lets the human choose from the lists of the agent, and begins again with another one", async () => {
    open();
    await chooseAgent();
    await choose("Access", "Edit files");
    await choose("Model", "Large 2");
    await submit();
    expect(invite.mock.lastCall![0]).toMatchObject({
      access: "edit",
      model: "large",
    });

    await choose("Agent", "codex");
    expect(list("Access")).toHaveTextContent("Ask first");
    await waitFor(() => expect(list("Model")).toHaveTextContent("Small 2"));
    await submit();
    expect(invite.mock.lastCall![0]).not.toHaveProperty("model");
  });

  it("shares exactly the messages that were ticked", async () => {
    open();
    await chooseAgent();
    await advanced();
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

    expect(invite.mock.calls[0][1]).toEqual({
      mode: "selected",
      messageIds: ["In the store."],
    });
  });

  it("goes on from a session, unless another thread already uses it", async () => {
    open();
    await chooseAgent();
    await advanced();
    await userEvent.click(list("Session"));
    expect(offered()).toEqual(["New session", "review", "notes"]);
    await userEvent.keyboard("{Escape}");
    await choose("Session", "review");
    // It can have another model than new ones.
    expect(list("Model")).toHaveTextContent(/^Model/);
    await submit();

    const [body] = invite.mock.calls[0];
    expect(body.nativeSessionId).toBe("review");
    // The session has its own folder.
    expect(body.cwd).toBeUndefined();
  });

  it("does not offer a session already invited to the new chat", async () => {
    render(
      <InviteDialog
        directory={directory}
        project="porta"
        others={[session("review", "porta")]}
        onInvite={invite}
        onClose={onClose}
      />,
    );
    await chooseAgent();
    await userEvent.click(list("Session"));
    expect(offered()).toEqual(["New session", "notes"]);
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
    await advanced();
    await userEvent.click(list("Session"));
    const groups = within(screen.getByRole("listbox")).getAllByRole("group");
    expect(groups.map(({ textContent }) => textContent)).toEqual([
      "From this threadnotes",
      "In portareview",
    ]);
  });

  it("keeps the chosen session while the list goes without it", async () => {
    const { change } = open();
    await chooseAgent();
    await advanced();
    await choose("Session", "review");
    // The agent did not answer in time.
    change({ sessions: [session("notes", "website")] });
    expect(list("Session")).toHaveTextContent("review");
    expect(screen.queryByRole("combobox", { name: "Folder" })).toBeNull();
    change({});
    await userEvent.click(list("Session"));
    expect(offered().filter((name) => name === "review")).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    await submit();
    expect(invite.mock.calls[0][0].nativeSessionId).toBe("review");
  });

  it("offers no access levels for an agent that has none", async () => {
    const { agents, ...machine } = environment();
    const withoutLevels = agents.map((info) => ({
      ...info,
      capabilities: { ...info.capabilities, accessLevels: [] },
    }));
    open({ environments: [{ ...machine, agents: withoutLevels }] });
    await chooseAgent();
    expect(list("Access")).toBeDisabled();
    expect(list("Access")).toHaveTextContent("As set in claude");
  });

  it("does not close another window after it was closed itself", async () => {
    let answer!: () => void;
    invite.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)));
    const { unmount } = open();
    await chooseAgent();
    await submit();
    unmount();
    answer();
    await invite.mock.results[0].value;
    await Promise.resolve();
    expect(onClose).not.toHaveBeenCalled();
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
    expect(onClose).not.toHaveBeenCalled();
  });
});
