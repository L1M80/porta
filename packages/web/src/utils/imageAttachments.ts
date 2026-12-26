import type { Attachment } from "../contract";
import type { MediaAttachment } from "../types";

const SVG = "image/svg+xml";
export const IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  SVG,
  "image/webp",
];
const RASTER_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const PASSTHROUGH_TYPES = new Set(["image/gif", SVG]);
const MAX_ATTACHMENT_BYTES = 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 2621440;
const MAX_RASTER_DIMENSION = 2048;
/** A drawing can have any size. Its smallest letters should be readable. */
const DRAWING_DIMENSION = 1024;
const SCALE_STEPS = [1, 0.85, 0.7, 0.55];
const QUALITY_STEPS = [0.86, 0.76, 0.66, 0.56];

export interface PreparedAttachment extends MediaAttachment {
  bytes: number;
}

export interface PrepareOptions {
  /** Turns drawings (SVG) into pixels, for agents that only take those. */
  asPixels?: boolean;
}

export const isImageType = (type: string) => IMAGE_TYPES.includes(type);

export function formatAttachmentBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result.split(",")[1] ?? "");
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function clampDimensions(width: number, height: number) {
  const longestEdge = Math.max(width, height);
  if (longestEdge <= MAX_RASTER_DIMENSION) return { width, height };
  const ratio = MAX_RASTER_DIMENSION / longestEdge;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Failed to decode ${file.name}`));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Image compression failed"));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality,
    );
  });
}

function sizeOf(file: File, img: HTMLImageElement) {
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (file.type !== SVG) return clampDimensions(width, height);
  // Some browsers draw nothing when the file does not say how big it is.
  if (!width || !height) {
    throw new Error(`${file.name} has no size. Attach it as a PNG instead.`);
  }
  const ratio = DRAWING_DIMENSION / Math.max(width, height);
  return { width: width * ratio, height: height * ratio };
}

async function transcodeRaster(file: File): Promise<PreparedAttachment> {
  const img = await loadImage(file);
  const baseSize = sizeOf(file, img);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");

  if (!ctx) {
    throw new Error("Canvas is unavailable for image processing");
  }

  for (const scale of SCALE_STEPS) {
    const width = Math.max(1, Math.round(baseSize.width * scale));
    const height = Math.max(1, Math.round(baseSize.height * scale));
    canvas.width = width;
    canvas.height = height;
    ctx.clearRect(0, 0, width, height);
    if (file.type === SVG) {
      // Black lines on nothing can arrive as black on black.
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(img, 0, 0, width, height);

    for (const mimeType of ["image/webp", "image/jpeg"]) {
      for (const quality of QUALITY_STEPS) {
        const blob = await canvasToBlob(canvas, mimeType, quality);
        if (blob.size <= MAX_ATTACHMENT_BYTES) {
          return {
            // A browser that cannot write WebP makes a PNG of it.
            mimeType: blob.type || mimeType,
            inlineData: await blobToBase64(blob),
            bytes: blob.size,
          };
        }
      }
    }
  }

  throw new Error(
    `Couldn't shrink ${file.name} below ${formatAttachmentBytes(MAX_ATTACHMENT_BYTES)}.`,
  );
}

export async function prepareAttachment(
  file: File,
  { asPixels = false }: PrepareOptions = {},
): Promise<PreparedAttachment> {
  if (asPixels && file.type === SVG) return transcodeRaster(file);
  if (RASTER_TYPES.has(file.type)) {
    if (file.size <= MAX_ATTACHMENT_BYTES) {
      return {
        mimeType: file.type,
        inlineData: await blobToBase64(file),
        bytes: file.size,
      };
    }
    return transcodeRaster(file);
  }

  if (PASSTHROUGH_TYPES.has(file.type)) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(
        `${file.name} is ${formatAttachmentBytes(file.size)}. GIF and SVG attachments must stay under ${formatAttachmentBytes(MAX_ATTACHMENT_BYTES)}.`,
      );
    }
    return {
      mimeType: file.type,
      inlineData: await blobToBase64(file),
      bytes: file.size,
    };
  }

  throw new Error(`Unsupported image type: ${file.type || "unknown"}`);
}

export async function prepareAttachments(
  files: File[],
  options?: PrepareOptions,
): Promise<PreparedAttachment[]> {
  const prepared: PreparedAttachment[] = [];
  let totalBytes = 0;

  for (const file of files) {
    const attachment = await prepareAttachment(file, options);
    totalBytes += attachment.bytes;
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new Error(
        `Attachments exceed ${formatAttachmentBytes(MAX_TOTAL_ATTACHMENT_BYTES)} total. Remove an image or use a smaller one.`,
      );
    }
    prepared.push(attachment);
  }

  return prepared;
}

export const dataUrl = ({ mimeType, data }: Attachment): string =>
  `data:${mimeType};base64,${data}`;

/** A picture that was sent, as if it had just been picked. */
export function toFile({ mimeType, data }: Attachment): File {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  return new File([bytes], "The picture", { type: mimeType });
}

export const attachmentLimits = {
  maxAttachmentBytes: MAX_ATTACHMENT_BYTES,
  maxTotalAttachmentBytes: MAX_TOTAL_ATTACHMENT_BYTES,
};
