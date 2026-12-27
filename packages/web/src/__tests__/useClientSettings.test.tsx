import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useClientSettings } from "../hooks/useClientSettings";

describe("useClientSettings", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("restores the settings after a reload", () => {
    const first = renderHook(() => useClientSettings());

    act(() => {
      first.result.current.updateSettings({ defaultPlannerType: "planning" });
    });
    first.unmount();

    const reloaded = renderHook(() => useClientSettings());

    expect(reloaded.result.current.settings.defaultPlannerType).toBe(
      "planning",
    );
  });

  it("follows other tabs, but not the agent they choose for a new chat", () => {
    const { result } = renderHook(() => useClientSettings());
    const newChatAgent = { environmentId: "local", adapterId: "codex" };
    act(() => result.current.updateSettings({ newChatAgent }));

    localStorage.setItem(
      "porta:settings",
      JSON.stringify({
        ...result.current.settings,
        defaultPlannerType: "planning",
        newChatAgent: { environmentId: "env_1", adapterId: "claude-code" },
      }),
    );
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "porta:settings" }),
      );
    });
    expect(result.current.settings).toMatchObject({
      defaultPlannerType: "planning",
      newChatAgent,
    });
  });
});
