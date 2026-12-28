/** What everybody says looks the same: a bubble, and in a thread, who says it. */

import type { ComponentProps, ReactNode } from "react";
import type { Thoughts } from "../types";
import { MarkdownContent } from "./MarkdownContent";
import { PlanBlock } from "./PlanBlock";
import { Thumbnails } from "./Thumbnails";
import { AgentName } from "./ui/AgentName";

interface BubbleProps {
  /** The human has written it. */
  isOwn?: boolean;
  /** The chat does not have it yet. */
  isUnconfirmed?: boolean;
  /** The message that this one answers. */
  quote?: ReactNode;
  /** What the agent thought before. */
  thoughts?: Thoughts;
  /** Addresses of pictures. */
  pictures?: string[];
  /** Says why something is missing. */
  notice?: string;
  /** Markdown. */
  text: string;
  /** It stands there as it was typed. */
  isPlain?: boolean;
  /** Name of the machine it comes from, unless it is the one of the server. */
  machine?: string;
  /** What can be done with it. */
  actions?: ReactNode;
}

/** What somebody has said. */
export const Bubble = ({
  isOwn,
  isUnconfirmed,
  quote,
  thoughts,
  pictures = [],
  notice,
  text,
  isPlain,
  machine,
  actions,
}: BubbleProps) => (
  <div
    className={`message ${isOwn ? "user" : "assistant"} ${isUnconfirmed ? "unconfirmed" : ""}`}
  >
    <div className="chat-block message-body">
      {quote}
      {thoughts && <PlanBlock thoughts={thoughts} machine={machine} />}
      {pictures.length > 0 && <Thumbnails urls={pictures} />}
      {notice && <p className="hint">{notice}</p>}
      {text &&
        (isPlain ? (
          <p className="as-typed">{text}</p>
        ) : (
          <MarkdownContent text={text} machine={machine} />
        ))}
      {actions && <div className="msg-actions">{actions}</div>}
    </div>
  </div>
);

/** What belongs together in a thread: who speaks, what they say and do. */
export const Turn = (props: ComponentProps<"section">) => (
  <section className="turn" {...props} />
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
  /** The human speaks. They have no name here. */
  isOwn?: boolean;
  name?: string;
  adapterId?: string;
  /** Whom the human has asked, for example "To Codex". */
  to?: string;
  /** What the agent does right now. */
  state?: string;
  /** ISO 8601. */
  time?: string;
  /** What else there is to know, each in a word or two. */
  notes?: (string | false)[];
  children?: ReactNode;
}

/** Who speaks, and since when. */
export const TurnHeader = ({
  isOwn,
  name,
  adapterId,
  to,
  state,
  time,
  notes = [],
  children,
}: HeaderProps) => (
  <div className={`turn-header ${isOwn ? "own" : ""}`}>
    {name && <AgentName name={name} adapterId={adapterId} state={state} />}
    {to && <span>{to}</span>}
    {time && <time dateTime={time}>{timeOf(time)}</time>}
    {notes.map((note) => note && <span key={note}>{note}</span>)}
    {children}
  </div>
);
