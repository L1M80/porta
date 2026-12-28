import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { useModelChoice } from "../hooks/useModelChoice";
import type { ClientSettings, ModelInfo } from "../types";

const askForModels = vi.spyOn(api, "models");
const model = (label: string, id: string): ModelInfo => ({
  label,
  modelOrAlias: { model: id },
  supportsImages: false,
  isRecommended: false,
});
const [small, large] = [model("Small", "M1"), model("Large", "M2")];
const answer = {
  clientModelConfigs: [small, large],
  defaultOverrideModelConfig: { modelOrAlias: { model: "M2" } },
};

const settings = (defaultModel: string | null): ClientSettings => ({
  defaultModel,
  defaultPlannerType: "conversational",
  browserNotificationsEnabled: false,
});
const choose = (defaultModel: string | null) =>
  renderHook((usual) => useModelChoice(settings(usual), false, false), {
    initialProps: defaultModel,
  });

beforeEach(() => {
  vi.resetAllMocks();
  askForModels.mockResolvedValue(answer);
});

describe("the model of the next message", () => {
  it("is the one of the settings, by its name as soon as that is known", async () => {
    const { result } = choose("M1");
    expect(result.current).toMatchObject({ model: "M1", modelName: "M1" });
    await waitFor(() => expect(result.current.modelName).toBe("Small"));
    expect(result.current.model).toBe("M1");
  });

  it.each([
    ["nobody has chosen one", null],
    ["Antigravity does not have it any more", "M0"],
  ])("is the usual one of Antigravity when %s", async (_, chosen) => {
    const { result } = choose(chosen);
    await waitFor(() => expect(result.current.modelName).toBe("Large"));
    expect(result.current.model).toBe("M2");
  });

  it("is up to Antigravity when it does not say what is usual", async () => {
    askForModels.mockResolvedValue({ clientModelConfigs: [small] });
    const { result } = choose("M0");
    await waitFor(() => expect(result.current.list.models).toHaveLength(1));
    expect(result.current.model).toBeUndefined();
    expect(result.current.modelName).toBeUndefined();

    const recommended = { ...small, isRecommended: true };
    askForModels.mockResolvedValue({ clientModelConfigs: [recommended] });
    act(() => result.current.list.load());
    await waitFor(() => expect(result.current.model).toBe("M1"));
  });

  it("can be another one, until the settings change", async () => {
    const { result, rerender } = choose("M1");
    await waitFor(() => expect(result.current.modelName).toBe("Small"));
    act(() => result.current.setModel("M2"));
    expect(result.current.modelName).toBe("Large");
    rerender("M1");
    expect(result.current.modelName).toBe("Large");
    rerender(null);
    act(() => result.current.setModel("M1"));
    expect(result.current.modelName).toBe("Small");
    rerender("M2");
    expect(result.current.modelName).toBe("Large");
  });

  it("asks three times, and says when it was all in vain", async () => {
    vi.useFakeTimers();
    askForModels.mockRejectedValue(new Error("No answer"));
    const { result } = choose("M1");
    await act(() => vi.advanceTimersByTimeAsync(2_999));
    expect(result.current.list.failed).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(askForModels).toHaveBeenCalledTimes(3);
    expect(result.current.list.failed).toBe(true);
    expect(result.current).toMatchObject({ model: "M1", modelName: "M1" });
    vi.useRealTimers();

    askForModels.mockResolvedValue(answer);
    act(() => result.current.list.load());
    await waitFor(() => expect(result.current.modelName).toBe("Small"));
    expect(result.current.list.failed).toBe(false);
  });

  it("is asked for once more as soon as Antigravity is there", async () => {
    vi.useFakeTimers();
    askForModels.mockRejectedValue(new Error("No answer"));
    const { result, rerender } = renderHook(
      (isConnected) => useModelChoice(settings("M1"), isConnected, false),
      { initialProps: false },
    );
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(askForModels).toHaveBeenCalledTimes(3);
    askForModels.mockResolvedValue(answer);
    rerender(true);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(result.current.modelName).toBe("Small");
    expect(askForModels).toHaveBeenCalledTimes(4);
    vi.useRealTimers();
  });
});
