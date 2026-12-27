import { useEffect, useMemo, useRef } from "react";
import type { OutgoingMessage, OutgoingRequest } from "../api/outbox";
import { dataUrl } from "../utils/imageAttachments";
import { Bubble, MessageFrame, MessageHeader } from "./Message";
import { Outcome } from "./Outcome";
import { Quote } from "./Quote";
import { CopyButton } from "./ui/CopyButton";

interface Actions<R extends OutgoingRequest> {
  onSendAgain: (request: R) => void;
  /** Puts a message back into the composer, unless that is busy. */
  onEdit?: (request: R) => void;
  onDiscard: (request: R) => void;
  /** Says who gets a message, and where. Empty where that is obvious. */
  receiverOf?: (request: R) => string;
}

interface Props<R extends OutgoingRequest, A> extends Actions<R> {
  messages: OutgoingMessage<R, A>[];
}

/** Messages that the chat does not have yet. They stand below all others. */
export function OutgoingMessages<R extends OutgoingRequest, A>({
  messages,
  ...actions
}: Props<R, A>) {
  return messages.map((message) => (
    <OutgoingBubble
      key={message.request.clientMessageId}
      message={message}
      {...actions}
    />
  ));
}

interface BubbleProps<R extends OutgoingRequest, A> extends Actions<R> {
  message: OutgoingMessage<R, A>;
}

function OutgoingBubble<R extends OutgoingRequest, A>({
  message: { request, problem, lostImages },
  onSendAgain,
  onEdit,
  onDiscard,
  receiverOf,
}: BubbleProps<R, A>) {
  const pictures = useMemo(
    () => request.images?.map(dataUrl),
    [request.images],
  );
  const quote = request.replyTo?.quote;
  const receiver = receiverOf?.(request);
  const to = receiver && `To ${receiver}`;
  const ref = useRef<HTMLElement>(null);

  // The human may have answered something far above.
  // Braces matter: scrollIntoView returns a promise in newer browsers.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "end" });
  }, []);

  const edit =
    onEdit &&
    (() => {
      onDiscard(request);
      onEdit(request);
    });
  const button = (label: string, onClick?: () => void) => (
    <button
      type="button"
      className="btn small"
      disabled={!onClick}
      onClick={onClick}
    >
      {label}
    </button>
  );
  return (
    <MessageFrame ref={ref} isOwn className={problem ? "" : "unconfirmed"}>
      {(to || !problem) && (
        <MessageHeader to={to}>
          {/* The time stands here as soon as the message has arrived. */}
          {!problem && <span>Sending…</span>}
        </MessageHeader>
      )}
      <Bubble
        quote={quote && <Quote text={quote} />}
        pictures={pictures}
        text={request.text}
        // It has the same height as soon as it has arrived.
        actions={!problem && request.text && <CopyButton text={request.text} />}
      />
      {problem && (
        <Outcome
          hasFailed
          text={problem}
          role="alert"
          actions={
            <>
              {!lostImages && button("Send again", () => onSendAgain(request))}
              {button("Edit", edit)}
              {button("Discard", () => onDiscard(request))}
            </>
          }
        />
      )}
    </MessageFrame>
  );
}
