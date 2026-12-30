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
const onEffortChange = vi.fn();
const show = (
  adapterId: string,
  more: { value?: string; effort?: string; isGoingOn?: boolean } = {},
) =>
  render(
    <AgentModelSelect
      agent={{ environmentId: "local", adapterId }}
      onChange={onChange}
      onEffortChange={onEffortChange}
      {...more}
    />,
  );

beforeEach(() => vi.resetAllMocks());

describe("AgentModelSelect", () => {
  it("offers only native efforts and resets to the agent's default", async () => {
    ask.mockResolvedValue({
      models: [
        {
          id: "opus",
          name: "Opus",
          efforts: [{ level: "low" }, { level: "xhigh" }, { level: "max" }],
        },
      ],
      usual: "opus",
    });
    await act(async () => show("claude-code", { effort: "max" }));
    expect(list("Effort")).toHaveTextContent("Max");
    await userEvent.click(list("Effort"));
    expect(offered()).toEqual(["Default", "Low", "Extra High", "Max"]);
    await userEvent.keyboard("{Escape}");
    await choose("Effort", "Extra High");
    await choose("Effort", "Default");
    expect(onEffortChange.mock.calls).toEqual([["xhigh"], [undefined]]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("recognizes a saved variant and shows its actual default", async () => {
    ask.mockResolvedValue({
      models: [
        {
          id: "Neon (High)",
          name: "Neon",
          efforts: [
            { level: "low", model: "Neon (Low)", name: "Low" },
            { level: "high", model: "Neon (High)", name: "High" },
          ],
        },
      ],
    });
    await act(async () => show("antigravity", { value: "Neon (Low)" }));
    expect(list("Model")).toHaveTextContent("Neon");
    expect(list("Effort")).toHaveTextContent("Default (Low)");
    await choose("Effort", "High");
    expect(onEffortChange).toHaveBeenCalledExactlyOnceWith("high");
  });

  it("does not invent levels for a fixed model but allows an obsolete override to be cleared", async () => {
    ask.mockResolvedValue(MODELS);
    const { unmount } = await act(async () => show("fixed"));
    expect(screen.queryByRole("combobox", { name: "Effort" })).toBeNull();
    unmount();
    await act(async () => show("fixed", { effort: "max" }));
    await choose("Effort", "Default");
    expect(onEffortChange).toHaveBeenCalledExactlyOnceWith(undefined);
  });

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
        onEffortChange={onEffortChange}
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
