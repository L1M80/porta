import { useCallback, useRef, useState } from "react";
import { NEW_CHAT } from "../api/outboxes";
import type { Attachment } from "../contract";
import {
  isImageType,
  prepareAttachments,
  type PrepareOptions,
} from "../utils/imageAttachments";

const MAX_IMAGES = 5;
const PROBLEM_MS = 4_000;

export interface PickedImage {
  file: File;
  /** Shows the picture on this page. */
  url: string;
}

/** The pictures that are about to be sent in one chat. */
export interface ImagePicker {
  images: PickedImage[];
  /** Why a picture was not taken. It goes away by itself. */
  problem?: string;
  isPreparing: boolean;
  add: (files: Iterable<File>) => void;
  /** Takes the pictures of a message that was sent, however many there are. */
  putBack: (files: File[]) => void;
  remove: (images: PickedImage[]) => void;
  /** Takes the pictures along to a chat that has none yet. */
  moveTo: (chatId: string) => void;
  /** Whether there are pictures for a new chat, whichever chat is open. */
  hasForNewChat: boolean;
  /** Makes the pictures ready to be sent. Undefined when that fails. */
  prepare: (options?: PrepareOptions) => Promise<Attachment[] | undefined>;
}

const NO_IMAGES: PickedImage[] = [];
const TOO_MANY = `A message can have at most ${MAX_IMAGES} pictures.`;

const toPicked = (file: File): PickedImage => ({
  file,
  url: URL.createObjectURL(file),
});

/**
 * Keeps the pictures of every chat, like the text that has not been sent, but
 * only until the page is closed. Without an ID, they belong to a new chat.
 */
export function useImagePicker(chatId: string | null): ImagePicker {
  const key = chatId ?? NEW_CHAT;
  const [byChat, setByChat] = useState<Record<string, PickedImage[]>>({});
  const [problem, setProblem] = useState<string>();
  const [isPreparing, setPreparing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const images = byChat[key] ?? NO_IMAGES;

  const change = useCallback(
    (next: (images: PickedImage[]) => PickedImage[]) =>
      setByChat((all) => ({ ...all, [key]: next(all[key] ?? NO_IMAGES) })),
    [key],
  );
  const report = (message: string) => {
    setProblem(message);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setProblem(undefined), PROBLEM_MS);
  };

  const add = (files: Iterable<File>) => {
    const known = [...files].filter(({ type }) => {
      if (!isImageType(type)) {
        report(`Unsupported file type: ${type || "unknown"}`);
      }
      return isImageType(type);
    });
    const taken = known.slice(0, Math.max(0, MAX_IMAGES - images.length));
    if (taken.length < known.length) report(TOO_MANY);
    const added = taken.map(toPicked);
    change((before) => [...before, ...added]);
  };

  const putBack = useCallback(
    (files: File[]) => {
      const added = files.map(toPicked);
      change((after) => [...added, ...after]);
    },
    [change],
  );

  const remove = (gone: PickedImage[]) => {
    change((before) => before.filter((image) => !gone.includes(image)));
    for (const { url } of gone) URL.revokeObjectURL(url);
  };

  const moveTo = (other: string) =>
    setByChat(({ [key]: moved = NO_IMAGES, ...others }) => ({
      ...others,
      [other]: moved,
    }));

  const prepare = async (options?: PrepareOptions) => {
    if (images.length > MAX_IMAGES) {
      report(`${TOO_MANY} Remove some of them.`);
      return undefined;
    }
    setPreparing(true);
    try {
      const prepared = await prepareAttachments(
        images.map(({ file }) => file),
        options,
      );
      return prepared.map(({ mimeType, data }) => ({ mimeType, data }));
    } catch (err) {
      report(
        err instanceof Error ? err.message : "Failed to process attachments",
      );
      return undefined;
    } finally {
      setPreparing(false);
    }
  };

  return {
    images,
    problem,
    isPreparing,
    add,
    putBack,
    remove,
    moveTo,
    hasForNewChat: !!byChat[NEW_CHAT]?.length,
    prepare,
  };
}
