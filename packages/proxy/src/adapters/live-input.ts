/** Match a native follow-up even on clients that do not store prompt IDs. */
import { createHash } from "node:crypto";
import type { Attachment } from "../contract/index.js";
import { wholePrompt, type SteerRequest } from "./types.js";

export const keyOfUpdate = (input: SteerRequest) =>
  liveInputKey(input.nativeTurnId, wholePrompt(input), input.images);

/** Bound to the original turn. Do not put tracking text in the user's prompt. */
export function liveInputKey(
  nativeTurnId: string,
  text: string,
  images: Attachment[] = [],
): string {
  // Native history strips surrounding whitespace; leave the sent text alone.
  const hash = createHash("sha256").update(
    JSON.stringify([nativeTurnId, text.trim()]),
  );
  for (const { mimeType, data } of images)
    hash.update(mimeType).update("\0").update(data);
  return hash.digest("hex");
}
