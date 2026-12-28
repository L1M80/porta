import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { useWorkspaces } from "../hooks/useWorkspaces";

const getWorkspaces = vi.spyOn(api, "getWorkspaces");
const opened = (...names: string[]) => ({
  workspaceInfos: names.map((name) => ({
    workspaceUri: `file:///work/${name}`,
  })),
});
const conversation = (name: string, day: number) => ({
  id: `${name}-${day}`,
  summary: {
    lastModifiedTime: `2026-01-0${day}T10:00:00Z`,
    workspaces: [{ workspaceFolderAbsoluteUri: `file:///work/${name}` }],
  },
});
const conversations = [
  conversation("mobile", 3),
  conversation("porta", 8),
  conversation("website", 7),
  conversation("porta", 5),
];

const open = async (project = "porta") => {
  const { result } = renderHook(() =>
    useWorkspaces(conversations, project, true),
  );
  await act(async () => {});
  return result;
};

beforeEach(() => void vi.resetAllMocks());

describe("useWorkspaces", () => {
  it("finds new workspaces even if conversations never change", async () => {
    vi.useFakeTimers();
    try {
      getWorkspaces.mockResolvedValue(opened("porta"));
      const result = await open("new");
      expect(result.current.currentWorkspaceUri).toBeUndefined();
      getWorkspaces.mockResolvedValue(opened("porta", "new"));
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(result.current.currentWorkspaceUri).toBe("file:///work/new");
    } finally {
      vi.useRealTimers();
    }
  });

  it("looks again when the phone comes back without waiting for the next poll", async () => {
    getWorkspaces.mockResolvedValue(opened());
    const result = await open("next");
    getWorkspaces.mockResolvedValue(opened("next"));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(result.current.currentWorkspaceUri).toBe("file:///work/next");
  });

  it("puts a project without conversations first, then what was used last", async () => {
    getWorkspaces.mockResolvedValue(opened("website", "new"));
    const { current } = await open();
    expect(current).toEqual({
      workspaces: ["new", "porta", "website", "mobile"].map((name) => ({
        uri: `file:///work/${name}`,
        name,
      })),
      currentWorkspaceUri: "file:///work/porta",
      isLoaded: true,
    });
  });

  it("knows the projects of the conversations while Antigravity does not answer", async () => {
    let fail!: () => void;
    getWorkspaces.mockReturnValue(
      new Promise((_, reject) => (fail = () => reject(new Error("offline")))),
    );
    const result = await open("new");
    // The project of the page can still be among those that are open.
    expect(result.current.isLoaded).toBe(false);
    await act(async () => fail());
    expect(result.current.isLoaded).toBe(true);
    expect(result.current.workspaces[0].name).toBe("porta");
    expect(result.current.currentWorkspaceUri).toBeUndefined();
  });

  it("looks again what is open when something happens in a conversation", async () => {
    getWorkspaces.mockResolvedValue(opened("porta"));
    const { result, rerender } = renderHook(
      ({ known }) => useWorkspaces(known, "new", true),
      { initialProps: { known: conversations } },
    );
    await act(async () => {});
    expect(result.current.currentWorkspaceUri).toBeUndefined();

    getWorkspaces.mockResolvedValue(opened("porta", "new"));
    rerender({ known: [conversation("porta", 9), ...conversations] });
    await act(async () => {});
    expect(result.current.currentWorkspaceUri).toBe("file:///work/new");
  });

  it("asks once more when Antigravity starts, and does not go by the old answer", async () => {
    getWorkspaces.mockResolvedValue(opened());
    const none: typeof conversations = [];
    const { result, rerender } = renderHook(
      ({ connected }) => useWorkspaces(none, "porta", connected),
      { initialProps: { connected: false } },
    );
    await act(async () => {});
    expect(result.current).toMatchObject({ workspaces: [], isLoaded: true });

    let answer!: () => void;
    getWorkspaces.mockReturnValue(
      new Promise((resolve) => (answer = () => resolve(opened("porta")))),
    );
    rerender({ connected: true });
    expect(result.current.isLoaded).toBe(false);
    await act(async () => answer());
    expect(result.current).toMatchObject({
      currentWorkspaceUri: "file:///work/porta",
      isLoaded: true,
    });
  });
});
