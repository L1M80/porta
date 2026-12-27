import { memo, useMemo, type ReactNode } from "react";

import type { OutgoingMessage } from "../api/outbox";
import type { ChatRequest } from "../api/outboxes";
import type { TranscriptStream } from "../hooks/useTranscriptStream";
import { NEEDS_ANSWER, needsDots } from "../transforms/agentState";
import { beginsTurn, lastTurn, pinnedPlan } from "../transforms/chatTurns";
import { itemsToMessages } from "../transforms/itemsToMessages";
import type { ChatMessage } from "../types";
import { ANTIGRAVITY, LOCAL_ANTIGRAVITY } from "../utils/agents";
import { dataUrl } from "../utils/imageAttachments";
import { AtWork } from "./AtWork";
import { ChatArea } from "./ChatArea";
import { IconHistory } from "./Icons";
import { ItemCard, ReasoningCard, type RespondToApproval } from "./ItemCards";
import { Bubble, MessageFrame, MessageHeader } from "./Message";
import { OutgoingMessages } from "./OutgoingMessages";
import { TypingDots } from "./ui/Busy";
import { CopyButton } from "./ui/CopyButton";
import { IconButton } from "./ui/IconButton";
import { PageState } from "./ui/PageState";

interface Props {
  transcript: TranscriptStream;
  /** Present while Antigravity is at work: what it does right now. */
  state?: string;
  /** Messages that the chat does not have yet. */
  outgoing: OutgoingMessage<ChatRequest, true>[];
  onSendAgain: (request: ChatRequest) => void;
  onEdit?: (request: ChatRequest) => void;
  onDiscard: (request: ChatRequest) => void;
  /** Takes back a message, and everything after it. */
  onRevert: (message: ChatMessage) => void;
  onRespond: RespondToApproval;
}

const AGENT = { name: ANTIGRAVITY, adapterId: LOCAL_ANTIGRAVITY.adapterId };

interface SaidProps extends ChatMessage {
  /** Nobody can go back while the agent is at work. */
  isLocked: boolean;
  onRevert: (message: ChatMessage) => void;
}

/** Stays as it is while the agent writes something else. */
const Said = memo(function Said({ isLocked, onRevert, ...message }: SaidProps) {
  const { role, content, attachments, createdAt, stepIndex } = message;
  const pictures = useMemo(() => attachments?.map(dataUrl), [attachments]);
  return (
    <MessageFrame isOwn={role === "user"}>
      {role === "user" && createdAt && <MessageHeader time={createdAt} />}
      <Bubble
        pictures={pictures}
        text={content}
        actions={
          <>
            {/* Before the first one, there is nothing to go back to. */}
            {stepIndex > 0 && (
              <IconButton
                icon={<IconHistory size={14} />}
                label="Revert"
                disabled={isLocked}
                onClick={() => onRevert(message)}
              />
            )}
            {content && <CopyButton text={content} />}
          </>
        }
      />
    </MessageFrame>
  );
});

/** A chat with Antigravity: what was said, and every step in between. */
export function ChatPanel({
  transcript,
  state,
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
  } = transcript;
  const entries = useMemo(
    () => itemsToMessages(items, offset),
    [items, offset],
  );

  const isEmpty = entries.length === 0 && outgoing.length === 0;
  if (versionProblem) return <PageState kind="problem" text={versionProblem} />;
  if (isEmpty && loadFailed) {
    return (
      <PageState
        kind="problem"
        text={transcript.problem}
      />
    );
  }
  if (isEmpty && loading) return <PageState kind="loading" />;
  // The last items can all be without anything to show.
  if (isEmpty && !hasMore) {
    return <PageState kind="empty" text="No messages yet" />;
  }

  const newest = lastTurn(entries);
  /** The agent has not begun with its answer to what the human said last. */
  const isAsked =
    newest === entries.length || outgoing.some(({ problem }) => !problem);
  /** What the agent does in the turn that stands at the end. */
  const turnState = isAsked ? undefined : state;

  const plan = pinnedPlan(entries);
  const pinned = plan && (
    <div key="plan" className="message system">
      <ReasoningCard item={plan.step.item} isLive={!!turnState} />
    </div>
  );

  // One flat list: by its position in the transcript, a card keeps its state
  // when older items load above, and when the turn ends.
  const rows: ReactNode[] = entries.flatMap((entry, index) => {
    const { stepIndex, createdAt } = entry;
    return [
      beginsTurn(entries, index) && (
        <MessageHeader
          key={`turn-${stepIndex}`}
          {...AGENT}
          state={index === newest ? turnState : undefined}
          time={createdAt}
        />
      ),
      entry === plan?.above && pinned,
      entry.role !== "system" ? (
        <Said
          key={`${stepIndex}-said`}
          {...entry}
          isLocked={state !== undefined && state !== NEEDS_ANSWER}
          onRevert={onRevert}
        />
      ) : (
        entry !== plan?.step && (
          <div
            key={`${stepIndex}-${entry.item.kind}`}
            className="message system"
          >
            <ItemCard item={entry.item} onRespond={onRespond} />
          </div>
        )
      ),
    ];
  });
  if (!plan?.above) rows.push(pinned);

  return (
    <ChatArea
      count={entries.length + outgoing.length}
      hasMore={hasMore}
      loadOlder={loadOlder}
    >
      {rows}
      {turnState && needsDots(turnState) && <TypingDots />}
      <OutgoingMessages
        messages={outgoing}
        onSendAgain={onSendAgain}
        onEdit={onEdit}
        onDiscard={onDiscard}
      />
      {isAsked && state && <AtWork {...AGENT} state={state} />}
    </ChatArea>
  );
}
