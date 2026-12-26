import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { ThreadDetails } from "../components/thread/ThreadDetails";
import { agent, environment, snapshot } from "../test/threads";

vi.mock("../api/threads");

const update = vi.mocked(threadsApi.updateParticipant);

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

describe("ThreadDetails", () => {
  beforeEach(() => {
    vi.resetAllMocks();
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
        onDeleted={() => {}}
        onClose={() => {}}
      />,
      { wrapper: MemoryRouter },
    );
  });

  it("leads to the chat that Antigravity has on this machine", () => {
    const [link, ...others] = screen.getAllByRole("link", {
      name: "Open its own chat",
    });
    expect(link).toHaveAttribute("href", "/porta/c1");
    expect(link.closest(".agent-settings")).toHaveTextContent("@agy");
    expect(others).toEqual([]);
  });

  it("says how to switch on an agent that is off, and which machine is gone", () => {
    const settingsOf = (handle: string) =>
      screen.getByText(`@${handle}`).closest(".agent-settings");
    expect(settingsOf("agy")).toHaveTextContent(
      "set PORTA_AGENTS=codex,claude,antigravity in the .env file",
    );
    expect(settingsOf("agy-laptop")).toHaveTextContent(
      "Its machine is not connected to Porta any more.",
    );
    expect(settingsOf("codex")).not.toHaveTextContent("PORTA_AGENTS");
  });

  it("changes the model only when the human saves it", async () => {
    const model = screen.getByRole("textbox", { name: "Model of codex" });
    await userEvent.type(model, " gpt-6 ");
    await userEvent.tab();
    expect(update).not.toHaveBeenCalled();
    await userEvent.type(model, "{Enter}");
    expect(update.mock.calls).toEqual([["th_1", "codex", { model: "gpt-6" }]]);
  });

  it("says what went wrong next to the agent", async () => {
    update.mockRejectedValue(new Error("codex does not have this model."));
    const model = screen.getByRole("textbox", { name: "Model of codex" });
    await userEvent.type(model, "x{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "codex does not have this model.",
    );
    expect(model).toHaveValue("x");
  });

  it("asks once more before it deletes the thread", async () => {
    const click = (name: string) =>
      userEvent.click(screen.getByRole("button", { name }));
    await click("Delete thread");
    expect(threadsApi.remove).not.toHaveBeenCalled();
    await click("Delete");
    expect(threadsApi.remove).toHaveBeenCalledWith("th_1");
  });
});
