/** The kinds of pictures that every browser and every agent can read. */
const MIME_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export type ImageExtension = keyof typeof MIME_TYPES;

export const mimeTypeFor = (extension: ImageExtension): string =>
  MIME_TYPES[extension];

/** Goes by the content. What a client says about it could be wrong. */
export function imageExtension(data: Buffer): ImageExtension | undefined {
  const has = (text: string, at = 0) =>
    data.toString("latin1", at, at + text.length) === text;
  if (has("\x89PNG\r\n\x1a\n")) return "png";
  if (has("\xff\xd8\xff")) return "jpg";
  if (has("GIF87a") || has("GIF89a")) return "gif";
  if (has("RIFF") && has("WEBP", 8)) return "webp";
  return undefined;
}
