import { IconReply } from "./Icons";

interface Props {
  /** The words that are quoted, or the beginning of the message. */
  text?: string;
  /** Who has said it, if the page knows. */
  author?: string;
  /** Leads there. Leave it out when the message is not on the page. */
  onClick?: () => void;
}

/** What a message answers. */
export function Quote({ text, author, onClick }: Props) {
  const content = (
    <>
      <IconReply size={12} />
      {author && <strong>{author}</strong>}
      {text && <span className="one-line">{text}</span>}
    </>
  );
  if (!onClick) return <div className="quote">{content}</div>;
  return (
    <button type="button" className="quote" onClick={onClick}>
      {content}
    </button>
  );
}
