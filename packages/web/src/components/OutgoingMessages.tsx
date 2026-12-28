import { useMemo } from "react";
import type { OutgoingMessage, OutgoingRequest } from "../api/outbox";
import { dataUrl } from "../utils/imageAttachments";
import { IconAlertTriangle } from "./Icons";
import { Bubble, TurnHeader } from "./Message";
import { Quote } from "./Quote";
import { InfoCard } from "./StepCard";
import { CopyButton } from "./ui/CopyButton";

interface Actions<R extends OutgoingRequest> {
  onSendAgain: (request: R) => void;
  /** Puts a message back into the composer, unless that is busy. */
  onEdit?: (request: R) => void;
  onDiscard: (request: R) => void;
  /**
   * Says who was meant to get a message, and where. Empty where that is
   * obvious. Only for a chat that has not begun.
   */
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
    <Outgoing
      key={message.request.clientMessageId}
      message={message}
      {...actions}
    />
  ));
}

interface OutgoingProps<R extends OutgoingRequest, A> extends Actions<R> {
  message: OutgoingMessage<R, A>;
}

function Outgoing<R extends OutgoingRequest, A>({
  message: { request, problem, lostImages },
  onSendAgain,
  onEdit,
  onDiscard,
  receiverOf,
}: OutgoingProps<R, A>) {
  const { text, images, replyTo } = request;
  const pictures = useMemo(() => images?.map(dataUrl), [images]);
  const isFirst = !!receiverOf;
  const receiver = problem && receiverOf?.(request);

  const edit =
    onEdit &&
    (() => {
      onDiscard(request);
      onEdit(request);
    });
  const button = (label: string, onClick?: () => void) => (
    <button
      type="button"
      className="main-header-btn"
      disabled={!onClick}
      onClick={onClick}
    >
      {label}
    </button>
  );
  return (
    <>
      {receiver && <TurnHeader isOwn to={`To ${receiver}`} />}
      <Bubble
        isOwn
        isUnconfirmed={!problem}
        quote={replyTo?.quote && <Quote text={replyTo.quote} />}
        pictures={pictures}
        text={text}
        isPlain={isFirst}
        actions={text !== "" && !isFirst && <CopyButton text={text} />}
      />
      {problem && (
        <InfoCard
          icon={IconAlertTriangle}
          role="alert"
          actions={
            <>
              {!lostImages && button("Send again", () => onSendAgain(request))}
              {button("Edit", edit)}
              {button("Discard", () => onDiscard(request))}
            </>
          }
        >
          {problem}
        </InfoCard>
      )}
    </>
  );
}
