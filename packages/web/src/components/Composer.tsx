import {
  useRef,
  useState,
  type ClipboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { Draft } from "../hooks/useDraft";
import type { ImagePicker } from "../hooks/useImagePicker";
import type { MentionTarget } from "../transforms/recipients";
import { IMAGE_TYPES } from "../utils/imageAttachments";
import { IconPaperclip, IconReply, IconX } from "./Icons";
import { MessageField } from "./MessageField";
import { IconButton } from "./ui/IconButton";
import { Problem } from "./ui/Problem";

interface Props {
  draft: Draft;
  mentionable?: MentionTarget[];
  onSend: () => void;
  /** Nobody can be asked. */
  disabled?: boolean;
  /** The human can write already, but not send yet. */
  isWaiting?: boolean;
  placeholder?: string;
  /** Present while an agent works. */
  onStop?: () => void;
  stopLabel?: string;
  /** What the message answers. */
  reply?: { author: string; preview: string };
  onCancelReply?: () => void;
  /** What stands above the field, such as a problem. */
  above?: ReactNode;
  /** Who gets the message, and how the agent goes about it. */
  children?: ReactNode;
}

/** The place to write a message, with pictures. The same for every agent. */
export function Composer({
  draft: { text, setText, picker, input },
  mentionable,
  onSend,
  disabled = false,
  isWaiting = false,
  placeholder = "Send a message...",
  onStop,
  stopLabel = "Stop generation",
  reply,
  onCancelReply,
  above,
  children,
}: Props) {
  const [isDropTarget, setDropTarget] = useState(false);
  const { images, isPreparing, problem } = picker;
  const canSend =
    !disabled &&
    !isWaiting &&
    !isPreparing &&
    (text.trim() !== "" || images.length > 0);

  const onPaste = (event: ClipboardEvent) => {
    // Word and Excel add a picture of the text that they copy.
    if (hasText(event.clipboardData.getData("text/html"))) return;
    const files = [...event.clipboardData.items]
      .filter(({ type }) => type.startsWith("image/"))
      .flatMap((item) => item.getAsFile() ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    picker.add(files);
  };

  /** Wherever the box is touched, the human wants to write. */
  const focusText = ({ target }: MouseEvent) => {
    const isControl = (target as Element).closest(
      "button, input, .model-selector",
    );
    if (!isControl) input.current?.focus();
  };

  return (
    <div
      className={`chat-input-area ${isDropTarget ? "drag-over" : ""}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDropTarget(true);
      }}
      onDragLeave={() => setDropTarget(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDropTarget(false);
        picker.add(event.dataTransfer.files);
      }}
    >
      {above}
      {problem && <Problem>{problem}</Problem>}
      <Previews picker={picker} />
      <div className="chat-input-wrap" onClick={focusText}>
        {reply && (
          <div className="chat-input-reply">
            <IconReply size={13} />
            <span className="one-line">
              <strong>{reply.author}</strong> {reply.preview}
            </span>
            <IconButton
              icon={<IconX size={12} />}
              label="Do not reply to this message"
              onClick={onCancelReply}
            />
          </div>
        )}
        <MessageField
          input={input}
          text={text}
          setText={setText}
          mentionable={mentionable}
          placeholder={placeholder}
          onSend={canSend ? onSend : undefined}
          onPaste={onPaste}
          disabled={disabled}
          readOnly={isPreparing}
        />
        <div className="chat-input-bottom">
          <div className="chat-input-bottom-left">
            <AttachButton picker={picker} disabled={disabled || isPreparing} />
          </div>
          <div className="chat-input-bottom-right">
            {children}
            {onStop && (
              <IconButton
                className="chat-stop-btn"
                icon="■"
                label={stopLabel}
                onClick={onStop}
              />
            )}
            <IconButton
              className="chat-send-btn"
              icon="↑"
              label="Send"
              title={isPreparing ? "Processing images..." : "Send (Enter)"}
              disabled={!canSend}
              onClick={onSend}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/** A picture that was copied in a browser comes as HTML as well. */
const hasText = (html: string): boolean =>
  !!new DOMParser().parseFromString(html, "text/html").body.textContent.trim();

/** The pictures that go out with the message. */
function Previews({ picker: { images, remove } }: { picker: ImagePicker }) {
  if (images.length === 0) return null;
  return (
    <div className="attachment-previews">
      {images.map((image) => (
        <div key={image.url} className="attachment-thumb">
          <img src={image.url} alt="attachment" />
          <IconButton
            className="attachment-remove"
            icon="×"
            label="Remove picture"
            onClick={() => remove([image])}
          />
        </div>
      ))}
    </div>
  );
}

interface AttachButtonProps {
  picker: ImagePicker;
  disabled: boolean;
}

/** Opens the pictures on this device. */
function AttachButton({ picker, disabled }: AttachButtonProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton
        className="chat-action-icon-btn"
        icon={<IconPaperclip size={18} />}
        label="Attach image"
        disabled={disabled}
        onClick={() => input.current?.click()}
      />
      <input
        ref={input}
        type="file"
        accept={IMAGE_TYPES.join(",")}
        multiple
        hidden
        disabled={disabled}
        onChange={({ target }) => {
          if (target.files) picker.add(target.files);
          target.value = ""; // The same file can be chosen again.
        }}
      />
    </>
  );
}
