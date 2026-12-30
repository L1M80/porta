import { memo, useMemo, type Ref } from "react";

import type { OutgoingMessage } from "../api/outbox";
import type { ChatRequest } from "../api/outboxes";
import type { TranscriptStream } from "../hooks/useTranscriptStream";
import { NEEDS_ANSWER } from "../transforms/agentState";
import { isForHuman, type ChatTurn } from "../transforms/chatTurns";
import type { ChatMessage } from "../types";
import { dataUrl } from "../utils/imageAttachments";
import { ChatArea, type ChatAreaHandle } from "./ChatArea";
import { IconUndo } from "./Icons";
import { ItemCard, type RespondToApproval } from "./ItemCards";
import { Bubble } from "./Message";
import { OutgoingMessages } from "./OutgoingMessages";
import { TurnLine } from "./TurnLine";
import { CopyButton } from "./ui/CopyButton";
import { IconButton } from "./ui/IconButton";
import { PageState } from "./ui/PageState";

interface Props {
  ref?: Ref<ChatAreaHandle>;
  transcript: TranscriptStream;
  /** All that has loaded of it. */
  turns: ChatTurn[];
  /** The turn that goes on, or waits for the human. */
  live?: ChatTurn;
  /** What Antigravity does right now. Missing when it has nothing to do. */
  state?: string;
  /** The turn whose steps the work panel has right now. */
  shownTurn?: ChatTurn;
  onShowTurn: (turn: ChatTurn) => void;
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
  const { role, content, attachments } = message;
  const pictures = useMemo(() => attachments?.map(dataUrl), [attachments]);
  return (
    <Bubble
      isOwn={role === "user"}
      pictures={pictures}
      text={content}
      actions={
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
      }
    />
  );
});

/**
 * A chat with Antigravity: what was said, and what it needs from the human. A
 * line in each turn leads to everything else.
 */
export function ChatPanel({
  ref,
  transcript,
  turns,
  live,
  state,
  shownTurn,
  onShowTurn,
  outgoing,
  onSendAgain,
  onEdit,
  onDiscard,
  onRevert,
  onRespond,
}: Props) {
  const { loading, loadFailed, versionProblem, hasMore, loadOlder, wsRunning } =
    transcript;
  const isAsked = outgoing.some(({ problem }) => !problem);

  const isEmpty = turns.length === 0 && outgoing.length === 0;
  if (versionProblem) return <PageState kind="problem" text={versionProblem} />;
  if (isEmpty && loadFailed) {
    return <PageState kind="problem" text={transcript.problem} />;
  }
  if (isEmpty && loading) return <PageState kind="loading" />;
  // The last items can all be without anything to show.
  if (isEmpty && !hasMore) {
    return <PageState kind="empty" text="No messages yet" />;
  }

  const said = (message: ChatMessage) => (
    <Said
      key={`${message.stepIndex}-said`}
      {...message}
      isLocked={wsRunning || isAsked}
      onRevert={onRevert}
    />
  );
  // One flat list: by its position in the transcript, a card keeps its state
  // when older items load above.
  const rows = turns
    .flatMap((turn, index) => [
      turn.question && said(turn.question),
      ...turn.entries.map((entry) => {
        if (entry.role !== "system") return entry.content.trim() && said(entry);
        const { stepIndex, item } = entry;
        return (
          isForHuman(item) && (
            <ItemCard
              key={`${stepIndex}-${item.kind}`}
              item={item}
              onRespond={onRespond}
            />
          )
        );
      }),
      (turn === live || turn.steps > 0) && (
        <TurnLine
          // Neither older items nor the end of the turn change what follows.
          key={`${turns[index + 1]?.start ?? "end"}-work`}
          state={turn === live ? state : undefined}
          isBusy={turn === live && state !== NEEDS_ANSWER}
          steps={turn.steps}
          isCut={turn.isCut}
          isShown={turn === shownTurn}
          onOpen={() => onShowTurn(turn)}
        />
      ),
    ])
    .filter(Boolean);

  return (
    <ChatArea
      ref={ref}
      count={rows.length + outgoing.length}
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
      {isAsked && <TurnLine state={state} isBusy steps={0} />}
    </ChatArea>
  );
}
