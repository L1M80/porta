import { useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import type { ImagePicker } from "../hooks/useImagePicker";
import { IMAGE_TYPES } from "../utils/imageAttachments";
import { IconPaperclip } from "./Icons";

interface Props {
  picker: ImagePicker;
  children: ReactNode;
}

/** The place to write a message. It takes pictures that are dropped or pasted. */
export function InputArea({ picker, children }: Props) {
  const { images, problem, add, remove } = picker;
  const [isDropTarget, setDropTarget] = useState(false);

  const onPaste = (event: ClipboardEvent) => {
    // Word and Excel add a picture of the text that they copy.
    if (hasText(event.clipboardData.getData("text/html"))) return;
    const files = [...event.clipboardData.items]
      .filter(({ type }) => type.startsWith("image/"))
      .flatMap((item) => item.getAsFile() ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    add(files);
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
        add(event.dataTransfer.files);
      }}
      onPaste={onPaste}
    >
      {problem && (
        <div className="file-error-toast" role="alert">
          {problem}
        </div>
      )}
      {images.length > 0 && (
        <div className="attachment-previews">
          {images.map((image) => (
            <div key={image.url} className="attachment-thumb">
              <img src={image.url} alt="attachment" />
              <button
                type="button"
                className="attachment-remove"
                onClick={() => remove([image])}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {children}
    </div>
  );
}

/** A picture that was copied in a browser comes as HTML as well. */
const hasText = (html: string): boolean =>
  !!new DOMParser().parseFromString(html, "text/html").body.textContent.trim();

/** Opens the pictures on this device. */
export function AttachButton({
  picker,
  disabled,
}: {
  picker: ImagePicker;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="chat-action-icon-btn"
        onClick={() => input.current?.click()}
        title="Attach image"
        disabled={disabled}
      >
        <IconPaperclip size={18} />
      </button>
      <input
        ref={input}
        type="file"
        accept={IMAGE_TYPES.join(",")}
        multiple
        tabIndex={-1}
        aria-hidden="true"
        style={{
          position: "absolute",
          width: 0,
          height: 0,
          overflow: "hidden",
          opacity: 0,
          pointerEvents: "none",
        }}
        onChange={({ target }) => {
          if (target.files) picker.add(target.files);
          target.value = ""; // The same file can be chosen again.
        }}
        disabled={disabled}
      />
    </>
  );
}
