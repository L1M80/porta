import { useEffect, useRef } from "react";
import { showBrowserNotification } from "../utils/browserNotifications";
import type { ApprovalRequest, TranscriptItem } from "../contract";

interface UseChatNotificationsOptions {
  cascadeId: string;
  items: TranscriptItem[];
  loading: boolean;
  wsRunning: boolean;
  isConversationRunning: boolean;
  enabled: boolean;
  conversationTitle?: string;
}

interface PendingApprovalNotification {
  key: string;
  title: string;
  body: string;
}

const NOTIFICATION_TITLES: Record<ApprovalRequest["kind"], string> = {
  command: "Porta needs approval",
  file_access: "Porta needs file access",
  file_change: "Porta needs approval",
  tool: "Porta needs approval",
  question: "Porta needs an answer",
};

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}...`;
}

function cleanNotificationText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function latestAssistantReplyPreview(items: TranscriptItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.kind !== "agent_message") continue;

    const cleaned = cleanNotificationText(item.text);
    if (cleaned) return truncate(cleaned, 180);
  }

  return null;
}

function pendingRequest(item: TranscriptItem): ApprovalRequest | undefined {
  if (item.status !== "waiting") return undefined;
  if (item.kind === "approval") return item.request;
  return item.kind === "command" ? item.approval : undefined;
}

function pendingApprovalNotifications(
  items: TranscriptItem[],
): PendingApprovalNotification[] {
  return items.flatMap((item) => {
    const request = pendingRequest(item);
    if (!request) return [];

    const { id, kind, title, subject, questions } = request;
    const text = questions?.[0]?.text || subject || title;
    return {
      key: id,
      title: NOTIFICATION_TITLES[kind],
      body: truncate(text.replace(/^file:\/\//, ""), 120),
    };
  });
}

export function useChatNotifications({
  cascadeId,
  items,
  loading,
  wsRunning,
  isConversationRunning,
  enabled,
  conversationTitle,
}: UseChatNotificationsOptions): void {
  const initializedRef = useRef(false);
  const seenApprovalKeysRef = useRef<Set<string>>(new Set());
  const prevWsRunningRef = useRef(wsRunning);
  const prevOverallRunningRef = useRef(wsRunning || isConversationRunning);
  const runFinishedNotifiedRef = useRef(false);
  const cascadeRef = useRef(cascadeId);

  useEffect(() => {
    if (cascadeRef.current === cascadeId) return;

    cascadeRef.current = cascadeId;
    initializedRef.current = false;
    seenApprovalKeysRef.current = new Set();
    prevWsRunningRef.current = wsRunning;
    prevOverallRunningRef.current = wsRunning || isConversationRunning;
    runFinishedNotifiedRef.current = false;
  }, [cascadeId, isConversationRunning, wsRunning]);

  useEffect(() => {
    if (loading) return;

    const pendingApprovals = pendingApprovalNotifications(items);
    const currentPendingKeys = pendingApprovals.map(({ key }) => key);

    if (!initializedRef.current) {
      initializedRef.current = true;
      seenApprovalKeysRef.current = new Set(currentPendingKeys);
      prevWsRunningRef.current = wsRunning;
      prevOverallRunningRef.current = wsRunning || isConversationRunning;
      return;
    }

    const overallRunning = wsRunning || isConversationRunning;
    const startedRunning =
      (!prevWsRunningRef.current && wsRunning) ||
      (!prevOverallRunningRef.current && overallRunning);

    if (startedRunning) {
      runFinishedNotifiedRef.current = false;
    }

    const finishedRunning =
      (prevWsRunningRef.current && !wsRunning) ||
      (prevOverallRunningRef.current && !overallRunning);

    if (finishedRunning && !runFinishedNotifiedRef.current) {
      if (enabled) {
        const latestReply = latestAssistantReplyPreview(items);
        showBrowserNotification({
          title: "Porta job finished",
          body:
            latestReply ??
            (conversationTitle
              ? `${conversationTitle} is now idle.`
              : "The current session is now idle."),
          tag: `porta:${cascadeId}:run-finished`,
        });
      }
      runFinishedNotifiedRef.current = true;
    }

    for (const notification of pendingApprovals) {
      if (seenApprovalKeysRef.current.has(notification.key)) continue;

      if (enabled) {
        showBrowserNotification({
          title: notification.title,
          body: notification.body,
          tag: `porta:${cascadeId}:${notification.key}`,
        });
      }
      seenApprovalKeysRef.current.add(notification.key);
    }

    prevWsRunningRef.current = wsRunning;
    prevOverallRunningRef.current = overallRunning;
  }, [
    cascadeId,
    conversationTitle,
    enabled,
    isConversationRunning,
    items,
    loading,
    wsRunning,
  ]);
}
