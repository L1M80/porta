import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { useChatActions } from "../hooks/useChatActions";
import { BrowserRouter, useLocation } from "react-router-dom";
import * as client from "../api/client";

vi.mock("../api/client", () => ({
  api: {
    startConversation: vi.fn(),
    sendMessage: vi.fn(),
    stop: vi.fn(),
    revert: vi.fn(),
    deleteConversation: vi.fn(),
  },
}));

describe("useChatActions", () => {
  const defaultArgs = {
    activeId: "test-id",
    currentWorkspaceUri: "file:///test/ws",
    projectSlug: "test-ws",
    refresh: vi.fn(),
    conversations: [{ id: "test-id", summary: { stepCount: 5 } }],
  };

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <BrowserRouter>{children}</BrowserRouter>
  );

  it("initializes with correct default state", () => {
    const { result } = renderHook(() => useChatActions(defaultArgs), {
      wrapper,
    });

    expect(result.current.optimisticMessages).toEqual([]);
  });

  it("adds an optimistic message when sending", async () => {
    const { result } = renderHook(() => useChatActions(defaultArgs), {
      wrapper,
    });

    vi.mocked(client.api.sendMessage).mockResolvedValueOnce(undefined);

    await act(async () => {
      await result.current.handleSend("test message", null);
    });

    expect(result.current.optimisticMessages).toHaveLength(1);
    expect(result.current.optimisticMessages[0].content).toBe("test message");
    expect(result.current.optimisticMessages[0].optimisticState).toBe(
      "unconfirmed",
    );
    expect(client.api.sendMessage).toHaveBeenCalledWith(
      "test-id",
      [{ type: "text", text: "test message" }],
      expect.any(String),
      undefined,
      undefined,
      undefined,
      false,
    );
  });

  it("shows sent images right away", async () => {
    const { result } = renderHook(() => useChatActions(defaultArgs), {
      wrapper,
    });
    vi.mocked(client.api.sendMessage).mockResolvedValueOnce(undefined);

    await act(async () => {
      await result.current.handleSend("", null, [
        { mimeType: "image/png", inlineData: "aW1n" },
      ]);
    });

    expect(result.current.optimisticMessages[0].attachments).toEqual([
      { mimeType: "image/png", data: "aW1n" },
    ]);
  });

  it("opens a new chat outside of any project", async () => {
    vi.mocked(client.api.startConversation).mockResolvedValueOnce({
      cascadeId: "new-id",
    });
    const { result } = renderHook(
      () =>
        useChatActions({
          ...defaultArgs,
          activeId: null,
          currentWorkspaceUri: undefined,
          projectSlug: undefined,
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.handleSend("test message", null);
    });

    expect(window.location.pathname).toBe("/unknown/new-id");
  });

  it("removes confirmed optimistic messages by id", async () => {
    const { result } = renderHook(() => useChatActions(defaultArgs), {
      wrapper,
    });
    await act(async () => {
      await result.current.handleSend("first", null);
      await result.current.handleSend("second", null);
    });

    const [first, second] = result.current.optimisticMessages;
    const confirmFirst = () =>
      act(() =>
        result.current.confirmOptimisticMessages([first.optimisticId!]),
      );
    confirmFirst();
    expect(result.current.optimisticMessages).toEqual([second]);

    // The same messages in a new list would be reason enough to ask again.
    const remaining = result.current.optimisticMessages;
    confirmFirst();
    expect(result.current.optimisticMessages).toBe(remaining);
  });

  describe("when another chat opens", () => {
    /** The next message goes out, but arrives only when the test says so. */
    function slowly(request: "startConversation" | "sendMessage") {
      vi.spyOn(console, "error").mockImplementation(() => {});
      let arrive: () => void;
      let fail: () => void;
      vi.mocked(client.api[request]).mockReturnValueOnce(
        new Promise<never>((resolve, reject) => {
          arrive = () => resolve({ cascadeId: "new-id" } as never);
          fail = () => reject(new Error("offline"));
        }),
      );
      return {
        arrive: () => act(async () => arrive()),
        fail: () => act(async () => fail()),
      };
    }

    /** What the reader does and sees. No chat is the page for a new one. */
    function openApp(firstChat: string | null) {
      const { result, rerender } = renderHook(
        (activeId) => useChatActions({ ...defaultArgs, activeId }),
        { wrapper, initialProps: firstChat },
      );
      const shown = () =>
        result.current.optimisticMessages.map(({ content }) => content);
      return {
        send: (text: string) =>
          act(async () => void result.current.handleSend(text, null)),
        shown,
        /** With a tap in the sidebar, or with the Back button. */
        open(chatId: string | null, way: "tap" | "back" = "tap") {
          if (way === "tap") act(() => result.current.leaveChat());
          rerender(chatId);
          return shown();
        },
      };
    }

    it.each([
      ["an open one", "test-id", "sendMessage"],
      ["a new one", null, "startConversation"],
    ] as const)(
      "keeps a message for %s until somebody has seen that it failed",
      async (_chat, chatId, request) => {
        const { fail } = slowly(request);
        const { send, shown, open } = openApp(chatId);
        await send("Go");
        expect(open("other-id")).toEqual([]);
        expect(open(chatId, "back")).toEqual(["Go"]);

        open("other-id");
        await fail();
        expect(shown()).toEqual([]);
        expect(open(chatId)).toEqual(["Go", "Failed to send: offline"]);
        open("other-id");
        expect(open(chatId)).toEqual([]);
      },
    );

    it("forgets a message that has arrived, because the chat shows it", async () => {
      const { arrive } = slowly("sendMessage");
      const { send, shown, open } = openApp("test-id");
      await send("Go");
      open("other-id");
      await arrive();
      expect(open("test-id", "back")).toEqual([]);

      await send("Go on");
      expect(shown()).toEqual(["Go on"]);
      expect(open("test-id")).toEqual([]);
    });

    it("makes room for another new chat while a message waits for its own", async () => {
      const { fail } = slowly("startConversation");
      const { send, shown, open } = openApp(null);
      await send("Go");
      expect(open(null)).toEqual([]);
      // Somebody may be writing there by now, perhaps to another agent.
      await fail();
      expect(shown()).toEqual([]);
      open("other-id", "back");
      expect(open(null)).toEqual(["Go", "Failed to send: offline"]);
      expect(open(null)).toEqual([]);
    });

    it.each([
      ["before somebody leaves", true, true],
      ["after somebody has left", true, false],
      ["after somebody has left both on one page", false, false],
    ])(
      "tells that the first of two new chats failed %s",
      async (_when, makesRoom, failsFirst) => {
        const first = slowly("startConversation");
        const second = slowly("startConversation");
        const { send, open } = openApp(null);
        await send("Go");
        if (makesRoom) open(null);
        await send("Go on");
        if (failsFirst) await first.fail();
        open("other-id", "back");
        if (!failsFirst) await first.fail();
        await second.arrive();
        expect(open(null)).toEqual(["Go", "Failed to send: offline"]);
        expect(open(null)).toEqual([]);
      },
    );

    it("takes the first message along into the new chat", async () => {
      const started = slowly("startConversation");
      const sent = slowly("sendMessage");
      vi.mocked(client.api.startConversation).mockResolvedValueOnce({
        cascadeId: "new-id",
      });
      window.history.replaceState(null, "", "/test-ws");
      const shown: string[] = [];
      const { result } = renderHook(
        () => {
          const activeId = useLocation().pathname.split("/")[2] ?? null;
          const actions = useChatActions({ ...defaultArgs, activeId });
          const messages = actions.optimisticMessages.map((msg) => msg.content);
          shown.push(`${activeId}: ${messages}`);
          return actions;
        },
        { wrapper },
      );
      const send = (text: string) =>
        act(async () => void result.current.handleSend(text, null));
      await send("Lost");
      await started.fail();

      shown.length = 0;
      await send("Go");
      await sent.fail();
      // It is there at every moment.
      expect([...new Set(shown)]).toEqual([
        "null: Lost,Failed to send: offline,Go",
        "new-id: Go",
        "new-id: Go,Failed to send: offline",
      ]);

      // The page for new chats starts empty, because its failure was seen.
      act(() => {
        result.current.leaveChat();
        window.history.replaceState(null, "", "/test-ws");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      expect(shown.at(-1)).toBe("null: ");
    });
  });
});
