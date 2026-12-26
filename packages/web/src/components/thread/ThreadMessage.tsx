import { useMemo, useState, type ReactNode } from "react";
import { threadsApi } from "../../api/threads";
import type { Message, Participant } from "../../contract";
import { renderMarkdown } from "../../utils/markdown";
import { messagePreview } from "../../utils/messagePreview";
import { IconChat, IconCheck, IconCopy, IconEyeOff, IconReply } from "../Icons";
import { MarkdownContent } from "../MarkdownContent";
import { Thumbnails } from "../Thumbnails";
import { AuthorLabel } from "./AuthorLabel";
import { QuotedText } from "./QuotedText";

interface Props {
  threadId: string;
  message: Message;
  author: Participant;
  /** Name of the machine it comes from, unless it is the one of the server. */
  machine?: string;
  /** The message this one answers, unless it stands right above. */
  answers?: { message: Message; author: Participant };
  /** Names of the agents that were asked, where that is not obvious. */
  askedAgents?: string;
  /** Agents that have not been shown this message. */
  hiddenFrom: Participant[];
  /** Porta started the turn in a discussion, not a question of the human. */
  automatic: boolean;
  /** `quote` is the text the reader has selected in the message. */
  onReply: (message: Message, quote?: string) => void;
  onShare: (participant: Participant, message: Message) => void;
  /** Steps and outcome of the run that wrote the message. */
  children?: ReactNode;
}

function timeOf(iso: string): string {
  const date = new Date(iso);
  const isToday = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, {
    ...(isToday ? {} : { month: "short", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
  });
}

function selectedText(messageId: string): string | undefined {
  const selection = window.getSelection();
  const isInside = document
    .getElementById(messageId)
    ?.contains(selection?.anchorNode ?? null);
  return (isInside && selection?.toString().trim()) || undefined;
}

function showMessage(messageId: string): void {
  const element = document.getElementById(messageId);
  element?.scrollIntoView({ block: "center" });
  // Marks the message for a moment. Works again for the same message.
  element?.classList.remove("found");
  requestAnimationFrame(() => element?.classList.add("found"));
}

export function ThreadMessage({
  threadId,
  message,
  author,
  machine,
  answers,
  askedAgents,
  hiddenFrom,
  automatic,
  onReply,
  onShare,
  children,
}: Props) {
  const html = useMemo(
    () => renderMarkdown(message.text, machine),
    [message.text, machine],
  );
  const [copied, setCopied] = useState(false);
  const isHuman = author.kind === "human";
  const quote = message.replyTo?.quote;

  const copy = async () => {
    await navigator.clipboard.writeText(message.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <article
      id={message.id}
      className={`message ${isHuman ? "user" : "assistant"} thread-message`}
    >
      <header className="thread-message-header">
        {!isHuman && <AuthorLabel participant={author} />}
        {askedAgents && <span>{askedAgents}</span>}
        <time dateTime={message.createdAt}>{timeOf(message.createdAt)}</time>
        {automatic && <span>automatic turn</span>}
        {message.status === "interrupted" && <span>not finished</span>}
      </header>
      <div className="chat-block message-body">
        {answers && (
          <button
            type="button"
            className="thread-reply-link"
            onClick={() => showMessage(answers.message.id)}
          >
            <IconReply size={12} />
            <strong>{answers.author.name}</strong>
            {/* An agent writes what it quotes in the message itself. */}
            {(isHuman || !quote) && (
              <span className="thread-reply-preview">
                {quote ?? messagePreview(answers.message)}
              </span>
            )}
          </button>
        )}
        {!answers && isHuman && quote && <QuotedText text={quote} />}
        {message.images && (
          <Thumbnails
            lazy
            urls={message.images.map(({ id }) =>
              threadsApi.imageUrl(threadId, id),
            )}
          />
        )}
        {!!message.missingImages && (
          <p className="thread-missing-images">
            Porta could not copy{" "}
            {message.missingImages === 1
              ? "a picture"
              : `${message.missingImages} pictures`}{" "}
            of this message.
          </p>
        )}
        {message.text && <MarkdownContent html={html} />}
        <div className="msg-actions">
          {hiddenFrom.map((participant) => (
            <button
              key={participant.id}
              type="button"
              className="thread-share-btn"
              title={`${participant.name} has not seen this message.`}
              onClick={() => onShare(participant, message)}
            >
              <IconEyeOff size={12} /> Share with {participant.name}
            </button>
          ))}
          <button
            type="button"
            className="msg-action-btn"
            title="Reply. Select text first to quote it."
            aria-label="Reply"
            // Keeps the selection that is about to be quoted.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onReply(message, selectedText(message.id))}
          >
            <IconChat size={13} />
          </button>
          {message.text && (
            <button
              type="button"
              className="msg-action-btn"
              title="Copy"
              aria-label="Copy"
              onClick={() => void copy()}
            >
              {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
            </button>
          )}
        </div>
      </div>
      {children}
    </article>
  );
}
