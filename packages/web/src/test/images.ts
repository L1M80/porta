/** Pictures for tests, and the hand that picks them. */

import { fireEvent } from "@testing-library/react";
import type { Attachment } from "../contract";

export const image = (name: string, type = "image/png") =>
  new File([name], name, { type });

/** What `image(name)` looks like when it is sent. */
export const uploaded = (name: string, mimeType = "image/png"): Attachment => ({
  mimeType,
  data: btoa(name),
});

export const pick = (...files: File[]) =>
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files },
  });

/**
 * Pastes what another app has copied: files, and text by its type. Returns
 * whether that is left to the browser.
 */
export const paste = (
  target: Element,
  files: File[],
  texts: Record<string, string> = {},
): boolean =>
  fireEvent.paste(target, {
    clipboardData: {
      items: [
        ...Object.keys(texts).map((type) => ({ type, getAsFile: () => null })),
        ...files.map((file) => ({ type: file.type, getAsFile: () => file })),
      ],
      getData: (type: string) => texts[type] ?? "",
    },
  });

/** Pictures that are about to be sent. */
export const previews = () =>
  document.querySelectorAll(".attachment-previews img");
