import { IconReply } from "../Icons";

/** What a message quotes from one that is not on the page. */
export function QuotedText({ text }: { text: string }) {
  return (
    <div className="thread-reply-link">
      <IconReply size={12} />
      <span className="thread-reply-preview">{text}</span>
    </div>
  );
}
