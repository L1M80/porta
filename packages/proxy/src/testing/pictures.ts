import type { Attachment } from "../contract/index.js";

/** Real pictures of one pixel. An agent refuses what it cannot decode. */
export const PIXELS = {
  red: {
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQD3A0FDAAAAAElFTkSuQmCC",
  },
  blue: {
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNgYPgPAAEDAQA2dBFAAAAAAElFTkSuQmCC",
  },
  gray: {
    mimeType: "image/jpeg",
    data: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z",
  },
} satisfies Record<string, Attachment>;

const BEGINNINGS = {
  png: Buffer.from("89504e470d0a1a0a", "hex"),
  jpg: Buffer.from("ffd8ffe0", "hex"),
  gif: Buffer.from("GIF89a"),
  webp: Buffer.from("RIFF\0\0\0\0WEBP"),
};

/**
 * Looks like a picture to Porta, which only reads the first bytes. The same name
 * and size always give the same one.
 */
export function picture(
  name: string,
  { size = 100, type = "png" as keyof typeof BEGINNINGS } = {},
): Buffer {
  const beginning = Buffer.concat([BEGINNINGS[type], Buffer.from(name)]);
  return Buffer.concat([beginning, Buffer.alloc(size)], size);
}

/** The way a client sends pictures along with a message. */
export const upload = (...pictures: Buffer[]): Attachment[] =>
  pictures.map((data) => ({
    mimeType: "image/png",
    data: data.toString("base64"),
  }));
