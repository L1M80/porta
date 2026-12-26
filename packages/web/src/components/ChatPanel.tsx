import { Fragment, memo, useEffect, useRef, useState, useMemo } from "react";

import { useChatNotifications } from "../hooks/useChatNotifications";
import { useTranscriptStream } from "../hooks/useTranscriptStream";
import { itemsToMessages } from "../transforms/itemsToMessages";
import {
  isUnconfirmedOptimisticMessage,
  mergeOptimisticMessages,
} from "../utils/optimisticMessages";
import { dataUrl } from "../utils/imageAttachments";
import { renderMarkdown } from "../utils/markdown";
import { MarkdownContent } from "./MarkdownContent";
import { ApprovalCard } from "./ApprovalCard";
import { ChatArea } from "./ChatArea";
import { CommandCard, FileChangeCard, SubagentCard } from "./ItemCards";
import { Thumbnails } from "./Thumbnails";
import {
  IconCopy,
  IconCheck,
  IconUndo,
  IconSearch,
  IconFileSearch,
  IconFolder,
  IconList,
  IconEye,
  IconMessageCircle,
  IconAlertTriangle,
  IconChevron,
} from "./Icons";
import type {
  ApprovalRequest,
  ApprovalResponse,
  TranscriptItem,
} from "../contract";
import type { CardItem, ChatMessage, TargetApp } from "../types";

type RespondToApproval = (
  approvalId: string,
  response: ApprovalResponse,
) => Promise<void>;

interface Props {
  cascadeId: string;
  targetApp?: TargetApp;
  onRevert: (stepIndex: number, editText?: string) => void;
  onRespond: RespondToApproval;
  onConfirmOptimistic?: (ids: string[]) => void;
  optimisticMessages?: ChatMessage[];
  refreshKey?: number;
  hardRefreshKey?: number;
  totalStepCount?: number;
  isConversationRunning?: boolean;
  browserNotificationsEnabled?: boolean;
  conversationTitle?: string;
  /** Called when the WS reports the agent went idle — triggers sidebar refresh. */
  onSidebarRefresh?: () => void;
}

/** Collapsible implementation plan block */
function ImplementationPlanBlock({
  plan,
  duration,
  live = false,
}: {
  plan: string;
  duration?: string;
  live?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(live);
  const renderedPlan = useMemo(() => renderMarkdown(plan), [plan]);
  let durationLabel = "";
  if (duration) {
    const match = duration.match(/([\d.]+)s/);
    if (match) {
      durationLabel = `${parseFloat(match[1]).toFixed(1)}s`;
    }
  }

  return (
    <details
      className={`implementation-plan-block${live ? " live" : ""}`}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="implementation-plan-header">
        <span className="implementation-plan-icon">
          <IconList size={13} />
        </span>
        <span className="implementation-plan-label">
          {live ? "Live implementation plan" : "Implementation plan"}
        </span>
        {live && (
          <span className="implementation-plan-live-badge">Live</span>
        )}
        {durationLabel && (
          <span className="implementation-plan-meta">{durationLabel}</span>
        )}
        <span className="implementation-plan-action">
          {open ? "Hide" : "View"}
        </span>
        <span className="implementation-plan-chevron">
          <IconChevron size={13} />
        </span>
      </summary>
      <div className="implementation-plan-content">
        <MarkdownContent html={renderedPlan} />
        <div className="implementation-plan-actions">
          <button
            className="msg-action-btn implementation-plan-copy"
            title="Copy implementation plan"
            onClick={() => {
              navigator.clipboard.writeText(plan).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
          </button>
        </div>
      </div>
    </details>
  );
}

interface LiveImplementationPlan {
  plan: string;
  duration?: string;
  stepIndex: number;
}

function latestImplementationPlan(
  items: TranscriptItem[],
  offset: number,
): LiveImplementationPlan | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.kind === "agent_message" && item.plan?.trim()) {
      return {
        plan: item.plan,
        duration: item.reasoningDuration,
        stepIndex: offset + index,
      };
    }
  }

  return null;
}

/** A message whose icon is not listed shows only its text. */
const MESSAGE_ICONS: Partial<
  Record<NonNullable<ChatMessage["icon"]>, typeof IconSearch>
> = {
  search: IconSearch,
  read: IconEye,
  outline: IconList,
  inspect: IconFileSearch,
  list: IconFolder,
  alert: IconAlertTriangle,
};

function PinnedImplementationPlanMessage({
  implementationPlan,
  live,
}: {
  implementationPlan: LiveImplementationPlan;
  live: boolean;
}) {
  return (
    <div className="message assistant pinned-implementation-plan-message">
      <div
        className={`chat-block message-body pinned-implementation-plan-body${
          live ? " live" : ""
        }`}
      >
        <ImplementationPlanBlock
          plan={implementationPlan.plan}
          duration={implementationPlan.duration}
          live={live}
        />
      </div>
    </div>
  );
}

function ItemCard({
  item,
  onRespond,
}: {
  item: CardItem;
  onRespond: RespondToApproval;
}) {
  const respondTo =
    ({ id }: ApprovalRequest) =>
    (response: ApprovalResponse) =>
      onRespond(id, response);

  switch (item.kind) {
    case "approval":
      return (
        <ApprovalCard
          request={item.request}
          waiting={item.status === "waiting"}
          onRespond={respondTo(item.request)}
        />
      );
    case "command":
      return (
        <CommandCard
          item={item}
          onRespond={item.approval && respondTo(item.approval)}
        />
      );
    case "file_change":
      return <FileChangeCard item={item} />;
    case "subagent":
      return <SubagentCard item={item} />;
  }
}

function SystemMessage({
  msg,
  onRespond,
}: {
  msg: ChatMessage;
  onRespond: RespondToApproval;
}) {
  const renderedContent = useMemo(
    () => renderMarkdown(msg.content),
    [msg.content],
  );

  if (msg.item) {
    return (
      <div className="message system">
        <ItemCard item={msg.item} onRespond={onRespond} />
      </div>
    );
  }

  const Icon = msg.icon && MESSAGE_ICONS[msg.icon];
  return (
    <div className="message system">
      <div className="chat-block step-card info-card">
        <div className="step-card-header">
          {Icon && (
            <span className="step-card-icon">
              <Icon size={12} />
            </span>
          )}
          <span
            className="info-card-text"
            dangerouslySetInnerHTML={{ __html: renderedContent }}
          />
        </div>
      </div>
    </div>
  );
}

/** Copy message text button */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="msg-action-btn"
      title="Copy"
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
    </button>
  );
}

/** Memoized message bubble — prevents WS-driven re-renders from destroying caret/selection */
interface MessageBubbleProps {
  msg: ChatMessage;
  isLocked: boolean;
  isUnconfirmed: boolean;
  suppressImplementationPlan?: boolean;
  onRevert: (stepIndex: number, editText?: string) => void;
}

const MessageBubble = memo(
  function MessageBubble({
    msg,
    isLocked,
    isUnconfirmed,
    suppressImplementationPlan = false,
    onRevert,
  }: MessageBubbleProps) {
    const renderedContent = useMemo(
      () => (msg.content ? renderMarkdown(msg.content) : ""),
      [msg.content],
    );
    const showImplementationPlan =
      Boolean(msg.thinking) && !suppressImplementationPlan;

    if (
      !showImplementationPlan &&
      !msg.content &&
      (!msg.attachments || msg.attachments.length === 0)
    ) {
      return null;
    }

    return (
      <div
        className={`message ${msg.role}${isUnconfirmed ? " unconfirmed" : ""}`}
      >
        <div className="chat-block message-body">
          {showImplementationPlan && msg.thinking && (
            <ImplementationPlanBlock
              plan={msg.thinking}
              duration={msg.thinkingDuration}
            />
          )}
          {msg.attachments && msg.attachments.length > 0 && (
            <Thumbnails urls={msg.attachments.map(dataUrl)} />
          )}
          {msg.content && <MarkdownContent html={renderedContent} />}
          {msg.content && (
            <div className="msg-actions">
              {msg.stepIndex >= 0 && (
                <button
                  className={`msg-action-btn ${isLocked ? "locked" : ""}`}
                  onClick={() => {
                    if (!isLocked) {
                      onRevert(
                        msg.stepIndex,
                        msg.role === "user" ? msg.content : undefined,
                      );
                    }
                  }}
                  title="Revert"
                  disabled={isLocked}
                >
                  <IconUndo size={13} />
                </button>
              )}
              <CopyButton text={msg.content} />
            </div>
          )}
        </div>
      </div>
    );
  },
  (prev, next) =>
    prev.msg.content === next.msg.content &&
    prev.msg.thinking === next.msg.thinking &&
    prev.msg.thinkingDuration === next.msg.thinkingDuration &&
    prev.msg.stepIndex === next.msg.stepIndex &&
    prev.msg.role === next.msg.role &&
    prev.msg.attachments === next.msg.attachments &&
    prev.isLocked === next.isLocked &&
    prev.isUnconfirmed === next.isUnconfirmed &&
    prev.suppressImplementationPlan === next.suppressImplementationPlan,
);

export function ChatPanel({
  cascadeId,
  targetApp = "all",
  onRevert,
  onRespond,
  onConfirmOptimistic,
  optimisticMessages = [],
  refreshKey = 0,
  hardRefreshKey = 0,
  totalStepCount,
  isConversationRunning = false,
  browserNotificationsEnabled = false,
  conversationTitle,
  onSidebarRefresh,
}: Props) {
  const {
    items,
    offset,
    loading,
    loadFailed,
    versionProblem,
    refresh,
    hardRefresh,
    hasMore,
    loadOlder,
    wsRunning,
  } = useTranscriptStream(
    cascadeId,
    totalStepCount,
    onSidebarRefresh,
    browserNotificationsEnabled,
    targetApp,
  );

  useChatNotifications({
    cascadeId,
    items,
    loading,
    wsRunning,
    isConversationRunning,
    enabled: browserNotificationsEnabled,
    conversationTitle,
  });

  const [
    pinnedImplementationPlanStepIndex,
    setPinnedImplementationPlanStepIndex,
  ] = useState<number | null>(null);

  // Soft re-fetch when refreshKey changes (e.g. after send)
  const prevKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey !== prevKeyRef.current) {
      prevKeyRef.current = refreshKey;
      refresh();
    }
  }, [refreshKey, refresh]);

  // Hard re-fetch when hardRefreshKey changes (e.g. after revert/stop)
  const prevHardKeyRef = useRef(hardRefreshKey);
  useEffect(() => {
    if (hardRefreshKey !== prevHardKeyRef.current) {
      prevHardKeyRef.current = hardRefreshKey;
      hardRefresh();
    }
  }, [hardRefreshKey, hardRefresh]);

  const serverMessages = useMemo(
    () => itemsToMessages(items, offset),
    [items, offset],
  );
  const liveImplementationPlan = useMemo(
    () => latestImplementationPlan(items, offset),
    [items, offset],
  );
  const {
    messages,
    confirmedOptimisticIds,
    hasUnconfirmedOptimistic,
  } = useMemo(
    () => mergeOptimisticMessages(serverMessages, optimisticMessages),
    [serverMessages, optimisticMessages],
  );

  useEffect(() => {
    if (confirmedOptimisticIds.length === 0 || !onConfirmOptimistic) return;
    onConfirmOptimistic(confirmedOptimisticIds);
  }, [confirmedOptimisticIds, onConfirmOptimistic]);

  const isLocked = wsRunning || hasUnconfirmedOptimistic;
  const showTyping = wsRunning || hasUnconfirmedOptimistic;
  const liveImplementationPlanActive =
    showTyping && liveImplementationPlan !== null;
  const pinnedImplementationPlan =
    liveImplementationPlan &&
    (liveImplementationPlanActive ||
      pinnedImplementationPlanStepIndex === liveImplementationPlan.stepIndex)
      ? liveImplementationPlan
      : null;
  const pinnedPlanInsertBeforeMessageIndex = useMemo(() => {
    if (!pinnedImplementationPlan) return -1;
    return messages.findIndex(
      (msg) =>
        msg.role === "assistant" &&
        msg.stepIndex >= pinnedImplementationPlan.stepIndex &&
        Boolean(msg.content.trim()),
    );
  }, [messages, pinnedImplementationPlan]);

  // A plan that was live stays pinned after the run.
  if (
    liveImplementationPlanActive &&
    pinnedImplementationPlanStepIndex !== liveImplementationPlan.stepIndex
  ) {
    setPinnedImplementationPlanStepIndex(liveImplementationPlan.stepIndex);
  }

  const problem =
    versionProblem ??
    (loadFailed && messages.length === 0
      ? "Could not load this chat. Trying again…"
      : null);
  if (problem) {
    return (
      <div className="chat-area">
        <div className="chat-empty" role="alert">
          <div className="chat-empty-icon">
            <IconAlertTriangle size={48} />
          </div>
          <div className="chat-empty-text chat-problem-text">{problem}</div>
        </div>
      </div>
    );
  }

  if (loading && messages.length === 0) {
    return (
      <div className="chat-area">
        <div className="chat-empty">
          <div className="loading-spinner" />
        </div>
      </div>
    );
  }

  // The last items can all be without anything to show.
  if (messages.length === 0 && !hasMore) {
    return (
      <div className="chat-area">
        <div className="chat-empty">
          <div className="chat-empty-icon">
            <IconMessageCircle size={48} />
          </div>
          <div className="chat-empty-text">No messages yet</div>
        </div>
      </div>
    );
  }

  return (
    <ChatArea
      count={messages.length}
      hasMore={hasMore}
      loadOlder={loadOlder}
    >
      {messages.map((msg, i) => {
        // Without `i`, cards keep their state when older items load above.
        const messageKey =
          msg.optimisticId ??
          (msg.stepIndex >= 0 ? msg.stepIndex : `local-${i}`);
        const pinnedPlanNode =
          pinnedImplementationPlan &&
          i === pinnedPlanInsertBeforeMessageIndex ? (
            <PinnedImplementationPlanMessage
              implementationPlan={pinnedImplementationPlan}
              live={liveImplementationPlanActive}
            />
          ) : null;

        if (msg.role === "system") {
          return (
            <Fragment key={messageKey}>
              {pinnedPlanNode}
              <SystemMessage msg={msg} onRespond={onRespond} />
            </Fragment>
          );
        }

        return (
          <Fragment key={messageKey}>
            {pinnedPlanNode}
            <MessageBubble
              msg={msg}
              isLocked={isLocked}
              isUnconfirmed={isUnconfirmedOptimisticMessage(msg)}
              suppressImplementationPlan={
                pinnedImplementationPlan?.stepIndex === msg.stepIndex
              }
              onRevert={onRevert}
            />
          </Fragment>
        );
      })}
      {pinnedImplementationPlan && pinnedPlanInsertBeforeMessageIndex < 0 && (
        <PinnedImplementationPlanMessage
          implementationPlan={pinnedImplementationPlan}
          live={liveImplementationPlanActive}
        />
      )}
      {showTyping && (
        <div className="message assistant">
          <div className="message-body">
            <div className="typing-indicator">
              <span />
              <span />
              <span />
            </div>
          </div>
        </div>
      )}
    </ChatArea>
  );
}
