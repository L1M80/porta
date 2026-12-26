import { useEffect, useMemo, useRef } from "react";
import type { OutgoingMessage } from "../../api/outbox";
import { dataUrl } from "../../utils/imageAttachments";
import { renderMarkdown } from "../../utils/markdown";
import { MarkdownContent } from "../MarkdownContent";
import { Thumbnails } from "../Thumbnails";
import { QuotedText } from "./QuotedText";

interface Props {
  message: OutgoingMessage;
  onSendAgain: () => void;
  /** Puts the message back into the composer, unless that is busy. */
  onEdit?: () => void;
  onDiscard: () => void;
}

/** A message that is not part of the thread yet. */
export function OutgoingBubble({
  message,
  onSendAgain,
  onEdit,
  onDiscard,
}: Props) {
  const { request, problem, lostImages } = message;
  const html = useMemo(() => renderMarkdown(request.text), [request.text]);
  const images = useMemo(() => request.images?.map(dataUrl), [request.images]);
  const quote = request.replyTo?.quote;
  const ref = useRef<HTMLDivElement>(null);

  // The human may have answered something far above.
  // Braces matter: scrollIntoView returns a promise in newer browsers.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "end" });
  }, []);

  const button = (label: string, onClick?: () => void) => (
    <button
      type="button"
      className="thread-btn"
      disabled={!onClick}
      onClick={onClick}
    >
      {label}
    </button>
  );
  return (
    <div
      ref={ref}
      className={`message user thread-message ${problem ? "" : "unconfirmed"}`}
    >
      <div className="chat-block message-body">
        {quote && <QuotedText text={quote} />}
        {images && <Thumbnails urls={images} />}
        {request.text && <MarkdownContent html={html} />}
      </div>
      {problem && (
        <div className="run-outcome failed" role="alert">
          <div className="run-outcome-text">{problem}</div>
          <div className="run-outcome-actions">
            {!lostImages && button("Send again", onSendAgain)}
            {button("Edit", onEdit)}
            {button("Discard", onDiscard)}
          </div>
        </div>
      )}
    </div>
  );
}
