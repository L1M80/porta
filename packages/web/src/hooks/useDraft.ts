import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { OutgoingRequest } from "../api/outbox";
import { toFile, type PrepareOptions } from "../utils/imageAttachments";
import { newId } from "../utils/newId";
import type { ImagePicker } from "./useImagePicker";

/** What the human is writing, and the field for it. */
export interface Draft {
  text: string;
  setText: (text: string) => void;
  picker: ImagePicker;
  input: RefObject<HTMLTextAreaElement | null>;
  /**
   * Hands over the message, and begins a new one. Pictures take a moment until
   * they are ready. If that fails, the message stays.
   */
  send: (
    deliver: (message: OutgoingRequest) => void,
    options?: PrepareOptions,
  ) => void;
  /** Puts back a message, above what the human has written since. */
  putBack: (message: Pick<OutgoingRequest, "text" | "images">) => void;
}

export function useDraft(
  text: string,
  setText: (text: string) => void,
  picker: ImagePicker,
): Draft {
  const input = useRef<HTMLTextAreaElement>(null);
  /** The human can go on writing until a message comes back. */
  const newest = useRef(text);
  useLayoutEffect(() => {
    newest.current = text;
  }, [text]);

  const send: Draft["send"] = (deliver, options) => {
    const picked = picker.images;
    const handOver = (images?: OutgoingRequest["images"]) => {
      deliver({ clientMessageId: newId(), text, ...(images && { images }) });
      setText("");
      picker.remove(picked);
    };
    if (picked.length === 0) return handOver();
    void picker.prepare(options).then((images) => images && handOver(images));
  };

  const { putBack: putBackImages } = picker;
  const putBack = useCallback<Draft["putBack"]>(
    ({ text: earlier, images = [] }) => {
      const parts = [earlier, newest.current];
      setText(parts.filter((part) => part.trim()).join("\n\n"));
      putBackImages(images.map(toFile));
      input.current?.focus();
    },
    [setText, putBackImages],
  );

  return { text, setText, picker, input, send, putBack };
}
