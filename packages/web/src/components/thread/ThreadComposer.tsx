import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { Participant } from "../../contract";
import type { ImagePicker } from "../../hooks/useImagePicker";
import { IconReply, IconX } from "../Icons";
import { AttachButton, InputArea } from "../InputArea";

interface Props {
  text: string;
  onTextChange: (text: string) => void;
  picker: ImagePicker;
  onSend: () => void;
  disabled?: boolean;
  placeholder: string;
  /** Agents to choose from. With a single agent there is nothing to choose. */
  agents?: Participant[];
  recipients?: string[];
  onRecipientsChange?: (ids: string[]) => void;
  /** Agents join in by themselves. */
  isOpen?: boolean;
  reply?: { author: string; preview: string };
  onCancelReply?: () => void;
  /** Present while an agent works. */
  onStop?: () => void;
  /** Lets the parent move the focus to the text. */
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}

/** Writes one message and shows which agents will answer it. */
export function ThreadComposer({
  text,
  onTextChange,
  picker,
  onSend,
  disabled = false,
  placeholder,
  agents = [],
  recipients = [],
  onRecipientsChange,
  isOpen = false,
  reply,
  onCancelReply,
  onStop,
  inputRef,
}: Props) {
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const input = inputRef ?? ownRef;
  const { images, isPreparing } = picker;
  const canSend =
    !disabled && !isPreparing && (text.trim() !== "" || images.length > 0);

  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [text, input]);

  const onKeyDown = (event: KeyboardEvent) => {
    // On a phone, Enter starts a new line. With an input method, it confirms.
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.nativeEvent.isComposing || window.innerWidth <= 480) return;
    event.preventDefault();
    if (canSend) onSend();
  };

  const toggle = (id: string) =>
    onRecipientsChange?.(
      recipients.includes(id)
        ? recipients.filter((other) => other !== id)
        : [...recipients, id],
    );

  return (
    <InputArea picker={picker}>
      <div className="chat-input-wrap">
        {reply && (
          <div className="thread-composer-reply">
            <IconReply size={13} />
            <span className="thread-reply-preview">
              <strong>{reply.author}</strong> {reply.preview}
            </span>
            <button
              type="button"
              className="msg-action-btn"
              aria-label="Do not reply to this message"
              onClick={onCancelReply}
            >
              <IconX size={12} />
            </button>
          </div>
        )}
        <div className="chat-input-top">
          <textarea
            ref={input}
            className="chat-input"
            aria-label="Message"
            placeholder={placeholder}
            value={text}
            onChange={(event) => onTextChange(event.target.value)}
            onKeyDown={onKeyDown}
            rows={1}
            disabled={disabled}
            // Unlike a disabled one, it keeps the focus.
            readOnly={isPreparing}
          />
        </div>
        <div className="chat-input-bottom">
          <div className="chat-input-bottom-left">
            <AttachButton picker={picker} disabled={disabled || isPreparing} />
            {agents.length > 1 && (
              <div
                className="thread-recipients"
                role="group"
                aria-label="Who answers"
              >
                {agents.map(({ id, name, agent }) => (
                  <button
                    key={id}
                    type="button"
                    className="thread-recipient"
                    data-agent={agent?.adapterId}
                    aria-pressed={recipients.includes(id)}
                    onClick={() => toggle(id)}
                  >
                    <span className="thread-author-dot" aria-hidden="true" />
                    {name}
                  </button>
                ))}
                {recipients.length === 0 && (
                  <span className="thread-hint">
                    {isOpen ? "Any agent can answer." : "Nobody will answer."}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="chat-input-bottom-right">
            {onStop && (
              <button
                type="button"
                className="chat-stop-btn"
                title="Stop"
                onClick={onStop}
              >
                ■
              </button>
            )}
            <button
              type="button"
              className="chat-send-btn"
              title="Send (Enter)"
              aria-label="Send"
              disabled={!canSend}
              onClick={onSend}
            >
              ↑
            </button>
          </div>
        </div>
      </div>
    </InputArea>
  );
}
