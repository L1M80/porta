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

  it("follows other tabs", () => {
    const { result } = renderHook(() => useClientSettings());

    localStorage.setItem(
      "porta:settings",
      JSON.stringify({ defaultPlannerType: "planning" }),
    );
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "porta:settings" }),
      );
    });

    expect(result.current.settings.defaultPlannerType).toBe("planning");
  });
});
