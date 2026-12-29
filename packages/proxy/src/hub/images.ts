/**
 * Pictures in messages: which ones Porta takes, and how many an agent gets.
 *
 * Any agent of a thread can be asked about any picture. So the strictest agent
 * sets the limits for all of them.
 */

import type { Attachment, Message, MessageImage } from "../contract/index.js";
import {
  imageExtension,
  mimeTypeFor,
  type ImageExtension,
} from "../image-type.js";
import { invalid } from "./errors.js";

/**
 * For all pictures of a message or a prompt. Antigravity cannot return a
 * message of more than 4 MiB, and base64 makes a picture a third larger.
 */
const MAX_BYTES = 2.5 * 1024 * 1024;
const MAX_PER_MESSAGE = 5;
/** When there are more, Claude only takes small ones. */
const MAX_PER_PROMPT = 20;

export interface CheckedImage {
  extension: ImageExtension;
  data: Buffer;
}

export const mimeTypeOf = (imageId: string): string =>
  mimeTypeFor(imageId.split(".")[1] as ImageExtension);

/** Undefined when it is no picture, or one that not every agent can read. */
export function readImage({ data }: Attachment): CheckedImage | undefined {
  const bytes = Buffer.from(data, "base64");
  const extension = imageExtension(bytes);
  return extension && { extension, data: bytes };
}

/** Throws when Porta cannot take one of them, or all of them together. */
export function checkImages(attachments: Attachment[]): CheckedImage[] {
  if (attachments.length > MAX_PER_MESSAGE) {
    throw invalid(`A message can have at most ${MAX_PER_MESSAGE} pictures.`);
  }
  const images = attachments.map((attachment) => {
    const image = readImage(attachment);
    if (image) return image;
    throw invalid("Porta takes pictures as PNG, JPEG, GIF and WebP.");
  });
  const bytes = images.reduce((sum, { data }) => sum + data.length, 0);
  if (bytes > MAX_BYTES) {
    throw invalid(
      "The pictures of a message can have at most 2.5 MB together. Send a smaller picture, or several messages.",
    );
  }
  return images;
}

/**
 * The pictures that an agent gets, each of them once, in the order of the
 * messages. Direct requests come first, then the newest context.
 */
export function pickImages(
  messages: Message[],
  triggerId: string,
  questions: string[] = [],
): MessageImage[] {
  const isTrigger = ({ id }: Message) =>
    id === triggerId || questions.includes(id);
  const byImportance = [
    ...messages.filter(isTrigger),
    ...messages.filter((message) => !isTrigger(message)).reverse(),
  ];
  const picked = new Set<string>();
  let bytesLeft = MAX_BYTES;
  for (const { id, bytes } of byImportance.flatMap(imagesOf)) {
    if (picked.has(id) || picked.size === MAX_PER_PROMPT) continue;
    if (bytes > bytesLeft) continue;
    bytesLeft -= bytes;
    picked.add(id);
  }
  const all = new Map(messages.flatMap(imagesOf).map((one) => [one.id, one]));
  return [...all.values()].filter(({ id }) => picked.has(id));
}

export const imagesOf = ({ images = [] }: Message): MessageImage[] => images;

/** The message without pictures that are lost. It says how many are missing. */
export function withoutImages(
  message: Message,
  lost: ReadonlySet<string>,
): Message {
  const images = imagesOf(message);
  const left = images.filter(({ id }) => !lost.has(id));
  if (left.length === images.length) return message;
  const missing = images.length - left.length;
  return {
    ...message,
    images: left,
    missingImages: (message.missingImages ?? 0) + missing,
  };
}
