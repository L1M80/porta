import { useState } from "react";
import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OutgoingRequest } from "../api/outbox";
import { Composer } from "../components/Composer";
import { useDraft } from "../hooks/useDraft";
import { useImagePicker } from "../hooks/useImagePicker";
import { image, paste, pick, previews, uploaded } from "../test/images";

const deliver = vi.fn<(message: OutgoingRequest) => void>();
const sent = () =>
  deliver.mock.calls.map(([{ text, images }]) => [text, images]);

/** What the pages have in common. */
function Page(props: Partial<Parameters<typeof Composer>[0]>) {
  const [text, setText] = useState("");
  const draft = useDraft(text, setText, useImagePicker("c1"));
  return (
    <Composer
      draft={draft}
      onSend={() => draft.send(deliver)}
      placeholder="Ask Codex"
      {...props}
    />
  );
}

const field = () => screen.getByRole("textbox", { name: "Message" });
const send = () => screen.getByRole("button", { name: "Send" });

beforeEach(() => {
  vi.clearAllMocks();
  let pictures = 0;
  URL.createObjectURL = vi.fn(() => `blob:${++pictures}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Composer", () => {
  it("sends the text, and begins a new message", async () => {
    render(<Page />);
    expect(send()).toBeDisabled();
    await userEvent.type(field(), "Why?");
    await userEvent.click(send());
    await userEvent.type(field(), "One{Shift>}{Enter}{/Shift}two{Enter}");
    expect(sent()).toEqual([
      ["Why?", undefined],
      ["One\ntwo", undefined],
    ]);
    expect(field()).toHaveValue("");
    const [first, second] = deliver.mock.calls.map(
      ([message]) => message.clientMessageId,
    );
    expect(first).not.toBe(second);
  });

  it("begins a new line with Enter on a phone", async () => {
    vi.stubGlobal("innerWidth", 390);
    render(<Page />);
    await userEvent.type(field(), "One{Enter}two");
    expect(field()).toHaveValue("One\ntwo");
    expect(deliver).not.toHaveBeenCalled();
  });

  it.each([
    ["still going on", { isComposing: true }],
    ["over in Safari, but the key belongs to it", { keyCode: 229 }],
  ])("does not send with Enter while a composition is %s", async (_, key) => {
    render(<Page />);
    await userEvent.type(field(), "部品");
    const enter = createEvent.keyDown(field(), { key: "Enter", ...key });
    fireEvent(field(), enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("lets the human write before a message can go out", async () => {
    const { rerender } = render(<Page isWaiting />);
    await userEvent.type(field(), "Why?{Enter}");
    expect(send()).toBeDisabled();
    expect(deliver).not.toHaveBeenCalled();
    expect(field()).toHaveValue("Why?");

    rerender(<Page />);
    expect(send()).toBeEnabled();
    rerender(<Page disabled />);
    expect(field()).toBeDisabled();
    expect(send()).toBeDisabled();
  });

  it("offers to stop an agent only while one works", async () => {
    const onStop = vi.fn();
    const { rerender } = render(<Page onStop={onStop} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Stop generation" }),
    );
    expect(onStop).toHaveBeenCalledOnce();
    rerender(<Page />);
    expect(
      screen.queryByRole("button", { name: "Stop generation" }),
    ).toBeNull();
  });

  describe("pictures", () => {
    it("sends what was picked, pasted and dropped", async () => {
      const { container } = render(<Page />);
      await userEvent.type(field(), "Look");
      pick(image("a"));
      const file = image("b", "image/jpeg");
      expect(paste(field(), [file], { "text/plain": "b.jpg" })).toBe(false);
      const area = container.querySelector(".chat-input-area")!;
      fireEvent.dragOver(area);
      expect(area).toHaveClass("drag-over");
      fireEvent.drop(area, {
        dataTransfer: { files: [image("c", "image/svg+xml")] },
      });
      expect(area).not.toHaveClass("drag-over");
      expect(previews()).toHaveLength(3);

      await userEvent.click(send());
      await vi.waitFor(() => expect(previews()).toHaveLength(0));
      expect(sent()).toEqual([
        [
          "Look",
          [
            uploaded("a"),
            uploaded("b", "image/jpeg"),
            uploaded("c", "image/svg+xml"),
          ],
        ],
      ]);
      expect(field()).toHaveValue("");
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
    });

    it("leaves pasted text to the browser", () => {
      render(<Page />);
      expect(paste(field(), [], { "text/plain": "Look" })).toBe(true);
      // A spreadsheet copies its cells as text, and adds a picture of them.
      const cells = {
        "text/plain": "a\tb",
        "text/html": "<table><tr><td>a</td><td>b</td></tr></table>",
      };
      expect(paste(field(), [image("cells")], cells)).toBe(true);
      expect(previews()).toHaveLength(0);
    });

    it("takes a picture that was copied on a web page", () => {
      render(<Page />);
      const html = '<meta charset="utf-8"><img src="crab.png" alt="A crab">';
      const texts = { "text/html": html };
      expect(paste(field(), [image("crab")], texts)).toBe(false);
      expect(previews()).toHaveLength(1);
    });

    it("sends a picture without words, but not one that was removed", async () => {
      render(<Page />);
      pick(image("a"), image("b"));
      const [remove] = screen.getAllByRole("button", {
        name: "Remove picture",
      });
      await userEvent.click(remove);
      await userEvent.click(send());
      await vi.waitFor(() => expect(sent()).toEqual([["", [uploaded("b")]]]));
    });

    it("takes five at most, and only types that agents can read", () => {
      render(<Page />);
      pick(...["a", "b", "c"].map((name) => image(name)));
      pick(...["d", "e", "f"].map((name) => image(name)));
      expect(previews()).toHaveLength(5);
      expect(screen.getByRole("alert")).toHaveTextContent(
        "A message can have at most 5 pictures.",
      );
      pick(image("g", "image/tiff"));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Unsupported file type: image/tiff",
      );
    });
  });
});
