import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentsApi } from "../api/threads";
import { AgentModelSelect } from "../components/ModelSelect";
import { choose, list, offered } from "../test/select";
import { MODELS } from "../test/threads";
import userEvent from "@testing-library/user-event";

vi.mock("../api/threads");

const ask = vi.mocked(agentsApi.models);
const onChange = vi.fn();
const show = (
  adapterId: string,
  more: { value?: string; isGoingOn?: boolean } = {},
) =>
  render(
    <AgentModelSelect
      agent={{ environmentId: "local", adapterId }}
      onChange={onChange}
      {...more}
    />,
  );

beforeEach(() => vi.resetAllMocks());

describe("AgentModelSelect", () => {
  it("offers what the agent offers, and shows the usual one until the human chooses", async () => {
    ask.mockResolvedValue(MODELS);
    await act(async () => show("codex"));
    expect(ask).toHaveBeenCalledWith({
      environmentId: "local",
      adapterId: "codex",
    });
    expect(list("Model")).toHaveTextContent("Small 2");
    await userEvent.click(list("Model"));
    expect(offered()).toEqual(["Large 2For complex work", "Small 2"]);
    await userEvent.keyboard("{Escape}");
    await choose("Model", "Large 2");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("large");
  });

  it("shows the last answer at once, and then the new one", async () => {
    ask.mockResolvedValueOnce(MODELS);
    const { unmount } = await act(async () => show("codex"));
    unmount();
    let answer!: (models: typeof MODELS) => void;
    ask.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    show("codex", { value: "large" });
    expect(list("Model")).toHaveTextContent("Large 2");
    await act(async () =>
      answer({ models: [{ id: "large", name: "Large 3" }] }),
    );
    expect(list("Model")).toHaveTextContent("Large 3");
  });

  it("shows a model that is not in the list by its ID", async () => {
    ask.mockResolvedValue({ ...MODELS, usual: "my-own" });
    const { rerender } = await act(async () => show("codex"));
    expect(list("Model")).toHaveTextContent("my-own");
    rerender(
      <AgentModelSelect
        agent={{ environmentId: "local", adapterId: "codex" }}
        value="old-one"
        onChange={onChange}
      />,
    );
    expect(list("Model")).toHaveTextContent("old-one");
  });

  it("does not name a model when the agent goes on with a session", async () => {
    ask.mockResolvedValue(MODELS);
    await act(async () => show("codex", { isGoingOn: true }));
    expect(list("Model")).toHaveTextContent(/^Model/);
  });

  it("asks again when the agent did not answer", async () => {
    ask.mockRejectedValueOnce(new Error("Not signed in."));
    await act(async () => show("claude"));
    expect(list("Model")).toHaveTextContent(/^Model/);
    ask.mockResolvedValueOnce(MODELS);
    await userEvent.click(list("Model"));
    const retry = () => screen.queryByText("⟳ Retry loading models");
    await userEvent.click(retry()!);
    expect(onChange).not.toHaveBeenCalled();
    expect(list("Model")).toHaveTextContent("Small 2");
    expect(retry()).toBeNull();
  });
});
