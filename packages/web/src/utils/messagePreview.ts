import type { Message } from "../contract";

/** A message in one line, also when it has no words. */
export function messagePreview({
  text,
  images = [],
  missingImages = 0,
}: Pick<Message, "text" | "images" | "missingImages">): string {
  const pictures = images.length + missingImages;
  if (text || pictures === 0) return text;
  return pictures === 1 ? "Picture" : `${pictures} pictures`;
}
