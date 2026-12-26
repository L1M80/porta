import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { useChatNotifications } from "../hooks/useChatNotifications";
import { showBrowserNotification } from "../utils/browserNotifications";
import type { ApprovalRequest, TranscriptItem } from "../contract";

vi.mock("../utils/browserNotifications", () => ({
  showBrowserNotification: vi.fn(),
}));

const showBrowserNotificationMock = vi.mocked(showBrowserNotification);

function waitingCommand(command = "npm install"): TranscriptItem {
  return {
    kind: "command",
    status: "waiting",
    command,
    approval: {
      id: "command-1",
      kind: "command",
      title: "Run this command?",
      subject: command,
      options: [],
    },
  };
}

function waitingApproval(request: Partial<ApprovalRequest>): TranscriptItem {
  return {
    kind: "approval",
    status: "waiting",
    request: {
      id: "approval-1",
      kind: "tool",
      title: "Allow tool access:",
      options: [],
      ...request,
    },
  };
}

describe("useChatNotifications", () => {
  beforeEach(() => {
    showBrowserNotificationMock.mockClear();
  });

  it("does not notify for approval requests present on initial load", () => {
    renderHook(() =>
      useChatNotifications({
        cascadeId: "cascade-1",
        items: [waitingCommand()],
        loading: false,
        wsRunning: false,
        isConversationRunning: false,
        enabled: true,
        conversationTitle: "Session",
      }),
    );

    expect(showBrowserNotificationMock).not.toHaveBeenCalled();
  });

  it("notifies once for new command approval requests", () => {
    const { rerender } = renderHook(
      ({ items }) =>
        useChatNotifications({
          cascadeId: "cascade-1",
          items,
          loading: false,
          wsRunning: false,
          isConversationRunning: false,
          enabled: true,
          conversationTitle: "Session",
        }),
      { initialProps: { items: [] as TranscriptItem[] } },
    );

    rerender({ items: [waitingCommand("pnpm test")] });
    rerender({ items: [waitingCommand("pnpm test")] });

    expect(showBrowserNotificationMock).toHaveBeenCalledTimes(1);
    expect(showBrowserNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Porta needs approval",
        body: "pnpm test",
        tag: "porta:cascade-1:command-1",
      }),
    );
  });

  it.each([
    [
      { kind: "tool", subject: "example.com" },
      { title: "Porta needs approval", body: "example.com" },
    ],
    [
      { kind: "file_access", subject: "file:///app/src/App.tsx" },
      { title: "Porta needs file access", body: "/app/src/App.tsx" },
    ],
    [
      { kind: "file_change", title: "Apply this change?" },
      { title: "Porta needs approval", body: "Apply this change?" },
    ],
    [
      {
        kind: "question",
        title: "Input requested",
        questions: [
          {
            id: "0",
            text: "Which store?",
            options: [],
            multiSelect: false,
            allowsText: true,
          },
        ],
      },
      { title: "Porta needs an answer", body: "Which store?" },
    ],
  ] satisfies [Partial<ApprovalRequest>, object][])(
    "notifies once for a new request of the kind $0.kind",
    (request, notification) => {
      const { rerender } = renderHook(
        ({ items }) =>
          useChatNotifications({
            cascadeId: "cascade-1",
            items,
            loading: false,
            wsRunning: true,
            isConversationRunning: true,
            enabled: true,
          }),
        { initialProps: { items: [] as TranscriptItem[] } },
      );

      rerender({ items: [waitingApproval(request)] });
      rerender({ items: [waitingApproval(request)] });

      expect(showBrowserNotificationMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining(notification),
      );
    },
  );

  it("notifies again when the same item makes another request", () => {
    const { rerender } = renderHook(
      ({ items }) =>
        useChatNotifications({
          cascadeId: "cascade-1",
          items,
          loading: false,
          wsRunning: true,
          isConversationRunning: true,
          enabled: true,
        }),
      { initialProps: { items: [] as TranscriptItem[] } },
    );

    rerender({ items: [waitingApproval({ id: "approval-1" })] });
    rerender({ items: [waitingApproval({ id: "approval-2" })] });

    expect(showBrowserNotificationMock).toHaveBeenCalledTimes(2);
  });

  it("stays quiet about requests that are settled", () => {
    const { rerender } = renderHook(
      ({ items }) =>
        useChatNotifications({
          cascadeId: "cascade-1",
          items,
          loading: false,
          wsRunning: true,
          isConversationRunning: true,
          enabled: true,
        }),
      { initialProps: { items: [] as TranscriptItem[] } },
    );

    rerender({
      items: [
        { ...waitingApproval({}), status: "done" },
        { ...waitingCommand(), status: "running" },
        { kind: "subagent", status: "waiting", action: "invoke", title: "", agents: [] },
      ],
    });

    expect(showBrowserNotificationMock).not.toHaveBeenCalled();
  });

  it("notifies once when websocket running transitions to idle", () => {
    const { rerender } = renderHook(
      ({ wsRunning }) =>
        useChatNotifications({
          cascadeId: "cascade-1",
          items: [
            {
              kind: "agent_message",
              text: "Build completed successfully.\n\nI updated the notification tests.",
            },
            { kind: "agent_message", text: "", reasoning: "Done." },
          ],
          loading: false,
          wsRunning,
          isConversationRunning: false,
          enabled: true,
          conversationTitle: "Build",
        }),
      { initialProps: { wsRunning: true } },
    );

    rerender({ wsRunning: false });
    rerender({ wsRunning: false });

    expect(showBrowserNotificationMock).toHaveBeenCalledTimes(1);
    expect(showBrowserNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Porta job finished",
        body: "Build completed successfully. I updated the notification tests.",
      }),
    );
  });

  it("tracks events while disabled without replaying them after enabling", () => {
    const { rerender } = renderHook(
      ({ enabled, items }) =>
        useChatNotifications({
          cascadeId: "cascade-1",
          items,
          loading: false,
          wsRunning: false,
          isConversationRunning: false,
          enabled,
        }),
      {
        initialProps: {
          enabled: false,
          items: [] as TranscriptItem[],
        },
      },
    );

    rerender({ enabled: false, items: [waitingCommand()] });
    rerender({ enabled: true, items: [waitingCommand()] });

    expect(showBrowserNotificationMock).not.toHaveBeenCalled();
  });
});
