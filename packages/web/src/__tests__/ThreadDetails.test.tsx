import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentsApi, threadsApi } from "../api/threads";
import { ThreadDetails } from "../components/thread/ThreadDetails";
import { choose, list } from "../test/select";
import { agent, environment, MODELS, snapshot } from "../test/threads";

vi.mock("../api/threads");

const update = vi.mocked(threadsApi.updateParticipant);
const remove = vi.mocked(threadsApi.removeParticipant);
const onClose = vi.fn();

/** An agent that goes on with its session "c1". */
const continuing = (id: string, environmentId = "local") =>
  agent(id, {
    agent: {
      environmentId,
      adapterId: "antigravity",
      nativeSessionId: "c1",
      access: "ask",
    },
  });

it("requires a second choice to delegate Full access and never offers it to a Reviewer", async () => {
  vi.resetAllMocks();
  vi.mocked(agentsApi.models).mockResolvedValue(MODELS);
  const { thread } = snapshot();
  for (const p of thread.participants) {
    if (p.agent)
      p.agent = { ...p.agent, access: "full", driver: p.id === "codex" };
  }
  render(
    <ThreadDetails
      thread={thread}
      environments={[environment()]}
      onInvite={() => {}}
      onClose={onClose}
    />,
    { wrapper: MemoryRouter },
  );
  expect(
    screen.getByText("Review only. Uses Ask first while assigned."),
  ).toBeVisible();
  const option = screen.getByRole("checkbox", { name: /Allow Full access/ });
  expect(option).not.toBeChecked();
  await userEvent.click(option);
  expect(update).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Allow Full access" }),
  );
  expect(update).toHaveBeenCalledExactlyOnceWith("th_1", "codex", {
    fullAccessInDiscussion: true,
  });
});

describe("ThreadDetails", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(agentsApi.models).mockResolvedValue(MODELS);
    const { thread } = snapshot();
    render(
      <ThreadDetails
        thread={{
          ...thread,
          participants: [
            ...thread.participants,
            continuing("agy"),
            continuing("agy-laptop", "env_1"),
          ],
        }}
        environments={[environment()]}
        onInvite={() => {}}
        onClose={onClose}
      />,
      { wrapper: MemoryRouter },
    );
  });

  const settingsOf = (handle: string) =>
    screen.getByText(`@${handle}`).closest<HTMLElement>(".agent-settings")!;

  it("leads to the chat that Antigravity has on this machine", () => {
    const [link, ...others] = screen.getAllByRole("link", {
      name: "Open its own chat",
    });
    expect(link).toHaveAttribute("href", "/porta/c1");
    expect(link.closest(".agent-settings")).toHaveTextContent("@agy");
    expect(others).toEqual([]);
  });

  it("says how to switch on an agent that is off, and which machine is gone", () => {
    expect(settingsOf("agy")).toHaveTextContent(
      "set PORTA_AGENTS=codex,claude,antigravity in the .env file",
    );
    expect(settingsOf("agy-laptop")).toHaveTextContent(
      "Its machine is not connected to Porta any more.",
    );
    expect(settingsOf("codex")).not.toHaveTextContent("PORTA_AGENTS");
  });

  it("assigns a single Driver in one request", async () => {
    await choose("Driver", "claude");
    expect(update).toHaveBeenCalledExactlyOnceWith("th_1", "claude", {
      driver: true,
    });
  });

  it("changes the model and the access of each agent", async () => {
    const settings = settingsOf("claude");
    await choose("Model", "Large 2", settings);
    await choose("Access", "Edit files", settings);
    expect(update.mock.calls).toEqual([
      ["th_1", "claude", { model: "large" }],
      ["th_1", "claude", { access: "edit" }],
    ]);
  });

  it("says what went wrong next to the agent", async () => {
    update.mockRejectedValue(new Error("codex does not have this model."));
    const settings = settingsOf("codex");
    await choose("Model", "Large 2", settings);
    expect(await within(settings).findByRole("alert")).toHaveTextContent(
      "codex does not have this model.",
    );
    expect(list("Model", settings)).toHaveTextContent("Small 2");
  });

  it("asks before it removes an agent", async () => {
    const question = { name: "Remove codex from this thread?" };
    const clickRemove = () =>
      userEvent.click(
        within(settingsOf("codex")).getByRole("button", { name: "Remove" }),
      );
    const answer = (name: string) =>
      userEvent.click(
        within(screen.getByRole("dialog", question)).getByRole("button", {
          name,
        }),
      );
    await clickRemove();
    await answer("Cancel");
    expect(screen.queryByRole("dialog", question)).toBeNull();
    expect(remove).not.toHaveBeenCalled();

    remove.mockRejectedValueOnce(new Error("No answer"));
    await clickRemove();
    await answer("Remove");
    const dialog = screen.getByRole("dialog", question);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("No answer");
    await answer("Remove");
    expect(remove).toHaveBeenLastCalledWith("th_1", "codex");
    expect(screen.queryByRole("dialog", question)).toBeNull();
  });

  it("closes settings without offering to delete the thread", async () => {
    expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(threadsApi.remove).not.toHaveBeenCalled();
  });
});
