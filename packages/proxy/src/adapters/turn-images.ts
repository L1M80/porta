/** The pictures in the history of a session. */

import type { Attachment } from "../contract/index.js";
import type { SessionTurn } from "./types.js";

/** Undefined stands for a picture that the agent has no copy of any more. */
export type StoredImage = Attachment | undefined;

export function countMissing(
  stored: StoredImage[],
): Pick<SessionTurn, "images" | "missingImages"> {
  const images = stored.filter((image) => image !== undefined);
  return { images, missingImages: stored.length - images.length };
}

/**
 * Characters of base64 in one history. Half of what a connection between two
 * machines carries at once, which leaves enough room for the texts.
 */
export const MAX_IMAGE_CHARS = 8 * 1024 * 1024;

/**
 * Keeps the newest pictures, as many as fit, or none when nobody asked for
 * them. The others are counted.
 *
 * @param turns Oldest first.
 */
export function limitImages(
  turns: SessionTurn[],
  withImages = false,
): SessionTurn[] {
  let left = withImages ? MAX_IMAGE_CHARS : 0;
  const limit = ({
    images = [],
    missingImages = 0,
    ...turn
  }: SessionTurn): SessionTurn => {
    const kept = images.filter(({ data }) => {
      const fits = data.length > 0 && data.length <= left;
      if (fits) left -= data.length;
      return fits;
    });
    const missing = missingImages + images.length - kept.length;
    return {
      ...turn,
      ...(kept.length > 0 ? { images: kept } : {}),
      ...(missing > 0 ? { missingImages: missing } : {}),
    };
  };
  return [...turns].reverse().map(limit).reverse();
}
