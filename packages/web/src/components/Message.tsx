/** What everybody says looks the same: a header, a bubble, and what belongs to it. */

import type { ComponentProps, ReactNode } from "react";
import { MarkdownContent } from "./MarkdownContent";
import { Thumbnails } from "./Thumbnails";
import { AgentName } from "./ui/AgentName";

interface FrameProps extends ComponentProps<"article"> {
  /** The human has written it. */
  isOwn?: boolean;
}

/** Holds a header, a bubble, and the steps and the outcome of a turn. */
export const MessageFrame = ({
  isOwn,
  className = "",
  ...rest
}: FrameProps) => (
  <article
    className={`message ${isOwn ? "user" : "assistant"} ${className}`}
    {...rest}
  />
);

function timeOf(iso: string): string {
  const date = new Date(iso);
  const isToday = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, {
    ...(isToday ? {} : { month: "short", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface HeaderProps {
  /** The agent that speaks. The human has no name here. */
  name?: string;
  adapterId?: string;
  /** Whom the human has asked, for example "To Codex". */
  to?: string;
  /** What the agent does right now. It takes the place of the time. */
  state?: string;
  /** ISO 8601. */
  time?: string;
  /** What else there is to know. */
  children?: ReactNode;
}

/** Who speaks, and since when. */
export const MessageHeader = ({
  name,
  adapterId,
  to,
  state,
  time,
  children,
}: HeaderProps) => (
  <div className="message-header">
    {name && <AgentName name={name} adapterId={adapterId} state={state} />}
    {to && <span>{to}</span>}
    {time && !state && <time dateTime={time}>{timeOf(time)}</time>}
    {children}
  </div>
);

interface BubbleProps {
  /** The message that this one answers. */
  quote?: ReactNode;
  /** Addresses of pictures. */
  pictures?: string[];
  /** Says why something is missing. */
  notice?: string;
  /** Markdown. */
  text: string;
  /** Name of the machine it comes from, unless it is the one of the server. */
  machine?: string;
  /** What can be done with it. */
  actions?: ReactNode;
}

/** What somebody has said. */
export const Bubble = ({
  quote,
  pictures = [],
  notice,
  text,
  machine,
  actions,
}: BubbleProps) => (
  <div className="chat-block bubble message-body">
    {quote}
    {pictures.length > 0 && <Thumbnails urls={pictures} />}
    {notice && <p className="hint">{notice}</p>}
    {text && <MarkdownContent text={text} machine={machine} />}
    {actions && <div className="msg-actions">{actions}</div>}
  </div>
);
