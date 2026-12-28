import { memo, useMemo, useState, type ReactNode } from "react";

import type { OutgoingMessage } from "../api/outbox";
import type { ChatRequest } from "../api/outboxes";
import type { TranscriptStream } from "../hooks/useTranscriptStream";
import { itemsToMessages } from "../transforms/itemsToMessages";
import { newestPlan, saidAfter } from "../transforms/livePlan";
import type { ChatMessage } from "../types";
import { dataUrl } from "../utils/imageAttachments";
import { ChatArea } from "./ChatArea";
import { IconUndo } from "./Icons";
import { ItemCard, type RespondToApproval } from "./ItemCards";
import { Bubble } from "./Message";
import { OutgoingMessages } from "./OutgoingMessages";
import { PlanBlock } from "./PlanBlock";
import { Typing } from "./ui/Busy";
import { CopyButton } from "./ui/CopyButton";
import { IconButton } from "./ui/IconButton";
import { PageState } from "./ui/PageState";

interface Props {
  transcript: TranscriptStream;
  /** Messages that the chat does not have yet. */
  outgoing: OutgoingMessage<ChatRequest, true>[];
  onSendAgain: (request: ChatRequest) => void;
  onEdit?: (request: ChatRequest) => void;
  onDiscard: (request: ChatRequest) => void;
  /** Takes back a message, and everything after it. */
  onRevert: (message: ChatMessage) => void;
  onRespond: RespondToApproval;
}

interface SaidProps extends ChatMessage {
  /** Nobody can go back while the agent is at work. */
  isLocked: boolean;
  onRevert: (message: ChatMessage) => void;
}

/** Stays as it is while the agent writes something else. */
const Said = memo(function Said({ isLocked, onRevert, ...message }: SaidProps) {
  const { role, content, attachments, thoughts } = message;
  const pictures = useMemo(() => attachments?.map(dataUrl), [attachments]);
  const isOwn = role === "user";
  if (!content && !isOwn && !thoughts) return null;
  return (
    <Bubble
      isOwn={isOwn}
      thoughts={thoughts}
      pictures={pictures}
      text={content}
      actions={
        (content || isOwn) && (
          <>
            <IconButton
              className={`msg-action-btn ${isLocked ? "locked" : ""}`}
              icon={<IconUndo size={13} />}
              label="Revert"
              disabled={isLocked}
              onClick={() => onRevert(message)}
            />
            {content && <CopyButton text={content} />}
          </>
        )
      }
    />
  );
});

/** A chat with Antigravity: what was said, and every step in between. */
export function ChatPanel({
  transcript,
  outgoing,
  onSendAgain,
  onEdit,
  onDiscard,
  onRevert,
  onRespond,
}: Props) {
  const {
    items,
    offset,
    loading,
    loadFailed,
    versionProblem,
    hasMore,
    loadOlder,
    wsRunning,
  } = transcript;
  const entries = useMemo(
    () => itemsToMessages(items, offset),
    [items, offset],
  );
  const isAsked = outgoing.some(({ problem }) => !problem);
  const isWorking = wsRunning || isAsked;

  // It leaves its message while the agent follows it, and does not go back as
  // long as the page is open.
  const plan = newestPlan(entries);
  const isLive = wsRunning && !isAsked;
  const [pinnedStep, setPinnedStep] = useState<number>();
  if (plan && isLive && plan.stepIndex !== pinnedStep) {
    setPinnedStep(plan.stepIndex);
  }
  const pinned = plan?.stepIndex === pinnedStep ? plan : undefined;
  const below = pinned && saidAfter(entries, pinned);

  const isEmpty = entries.length === 0 && outgoing.length === 0;
  if (versionProblem) return <PageState kind="problem" text={versionProblem} />;
  if (isEmpty && loadFailed) {
    return <PageState kind="problem" text={transcript.problem} />;
  }
  if (isEmpty && loading) return <PageState kind="loading" />;
  // The last items can all be without anything to show.
  if (isEmpty && !hasMore) {
    return <PageState kind="empty" text="No messages yet" />;
  }

  const pinnedPlan = pinned?.thoughts && (
    <div
      key="plan"
      className="message assistant pinned-implementation-plan-message"
    >
      <div
        className={`chat-block message-body pinned-implementation-plan-body ${isLive ? "live" : ""}`}
      >
        <PlanBlock thoughts={pinned.thoughts} isLive={isLive} />
      </div>
    </div>
  );
  // One flat list: by its position in the transcript, a card keeps its state
  // when older items load above, and when the turn ends.
  const rows: ReactNode[] = entries.flatMap((entry) => [
    entry === below && pinnedPlan,
    entry.role === "system" ? (
      <ItemCard
        key={`${entry.stepIndex}-${entry.item.kind}`}
        item={entry.item}
        onRespond={onRespond}
      />
    ) : (
      <Said
        key={`${entry.stepIndex}-said`}
        {...entry}
        thoughts={entry === pinned ? undefined : entry.thoughts}
        isLocked={isWorking}
        onRevert={onRevert}
      />
    ),
  ]);
  if (!below) rows.push(pinnedPlan);

  return (
    <ChatArea
      count={entries.length + outgoing.length}
      hasMore={hasMore}
      loadOlder={loadOlder}
    >
      {rows}
      <OutgoingMessages
        messages={outgoing}
        onSendAgain={onSendAgain}
        onEdit={onEdit}
        onDiscard={onDiscard}
      />
      {isWorking && <Typing />}
    </ChatArea>
  );
}
