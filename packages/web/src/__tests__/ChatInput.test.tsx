import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { api } from "../api/client";
import { ChatInput as Input } from "../components/ChatInput";
import { useImagePicker } from "../hooks/useImagePicker";
import { paste } from "../test/images";

function ChatInput(props: Omit<ComponentProps<typeof Input>, "picker">) {
  return <Input {...props} picker={useImagePicker("c1")} />;
}

describe("ChatInput", () => {
  const mockOnSend = vi.fn();
  const mockOnStop = vi.fn();
  const mockOnDraftChange = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(URL, "createObjectURL", {
      writable: true,
      value: vi.fn(() => "blob:mock"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      writable: true,
      value: vi.fn(),
    });
  });

  const defaultProps = {
    onSend: mockOnSend,
    onStop: mockOnStop,
    onDraftChange: mockOnDraftChange,
    isRunning: false,
    draft: "",
  };

  it("renders correctly", () => {
    render(<ChatInput {...defaultProps} />);
    expect(
      screen.getByPlaceholderText("Send a message..."),
    ).toBeInTheDocument();
  });

  it("calls onDraftChange when typing", () => {
    render(<ChatInput {...defaultProps} />);
    const textarea = screen.getByPlaceholderText("Send a message...");
    fireEvent.change(textarea, { target: { value: "hello" } });
    expect(mockOnDraftChange).toHaveBeenCalledWith("hello");
  });

  it("blocks oversized svg attachments before sending", async () => {
    const { container } = render(<ChatInput {...defaultProps} />);
    const fileInput = container.querySelector('input[type="file"]');
    expect(fileInput).not.toBeNull();

    const file = new File(
      [new Uint8Array(1024 * 1024 + 1)],
      "large.svg",
      { type: "image/svg+xml" },
    );

    fireEvent.change(fileInput as HTMLInputElement, {
      target: { files: [file] },
    });

    await waitFor(() => {
      expect(screen.getByAltText("attachment")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTitle("Send (Enter)"));

    await waitFor(() => {
      expect(mockOnSend).not.toHaveBeenCalled();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "GIF and SVG attachments must stay under",
      );
    });
  });

  describe("the model of the next message", () => {
    const onModelNameChange = vi.fn();
    const model = (label: string, id: string) => ({
      label,
      modelOrAlias: { model: id },
      supportsImages: false,
      isRecommended: false,
    });
    const models = {
      clientModelConfigs: [model("Small", "M1"), model("Large", "M2")],
    };
    const show = (defaultModel: string) =>
      render(
        <ChatInput
          {...defaultProps}
          defaultModel={defaultModel}
          onModelNameChange={onModelNameChange}
        />,
      );

    it("goes by its name as soon as that is known", async () => {
      let answer!: (list: typeof models) => void;
      vi.spyOn(api, "models").mockReturnValue(
        new Promise((resolve) => (answer = resolve)),
      );
      show("M1");
      expect(onModelNameChange).toHaveBeenLastCalledWith("M1");
      answer(models);
      fireEvent.click(await screen.findByText("Small"));
      expect(onModelNameChange).toHaveBeenLastCalledWith("Small");
      fireEvent.click(screen.getByRole("button", { name: "Large" }));
      expect(onModelNameChange).toHaveBeenLastCalledWith("Large");
    });

    it("has no name when Antigravity does not have it", async () => {
      vi.spyOn(api, "models").mockResolvedValue(models);
      show("M3");
      await waitFor(() =>
        expect(onModelNameChange).toHaveBeenLastCalledWith(undefined),
      );
    });
  });

  describe("pictures", () => {
    const image = (name: string, type = "image/png") =>
      new File([name], name, { type });
    /** What `image(name)` looks like when it is sent. */
    const sent = (name: string, mimeType = "image/png") => ({
      mimeType,
      inlineData: btoa(name),
    });
    const pick = (container: HTMLElement, ...files: File[]) =>
      fireEvent.change(container.querySelector('input[type="file"]')!, {
        target: { files },
      });
    const send = () => fireEvent.click(screen.getByTitle("Send (Enter)"));
    const previews = () => screen.queryAllByAltText("attachment");

    it("sends what was picked, pasted and dropped", async () => {
      const { container } = render(<ChatInput {...defaultProps} draft="Look" />);
      pick(container, image("a"));
      const textarea = screen.getByPlaceholderText("Send a message...");
      const file = image("b", "image/jpeg");
      expect(paste(textarea, [file], { "text/plain": "b.jpg" })).toBe(false);
      const area = container.querySelector(".chat-input-area")!;
      fireEvent.dragOver(area);
      expect(area).toHaveClass("drag-over");
      fireEvent.drop(area, {
        dataTransfer: { files: [image("c", "image/svg+xml")] },
      });
      expect(area).not.toHaveClass("drag-over");
      expect(previews()).toHaveLength(3);

      send();
      await waitFor(() => expect(mockOnSend).toHaveBeenCalledTimes(1));
      const [text, , media] = mockOnSend.mock.calls[0];
      expect(text).toBe("Look");
      expect(media).toEqual([
        sent("a"),
        sent("b", "image/jpeg"),
        sent("c", "image/svg+xml"),
      ]);
      expect(mockOnDraftChange).toHaveBeenLastCalledWith("");
      await waitFor(() => expect(previews()).toEqual([]));
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
    });

    it("leaves pasted text to the browser", () => {
      render(<ChatInput {...defaultProps} />);
      const textarea = screen.getByPlaceholderText("Send a message...");
      expect(paste(textarea, [], { "text/plain": "Look" })).toBe(true);
      // A spreadsheet copies its cells as text, and adds a picture of them.
      const cells = {
        "text/plain": "a\tb",
        "text/html": "<table><tr><td>a</td><td>b</td></tr></table>",
      };
      expect(paste(textarea, [image("cells")], cells)).toBe(true);
      expect(previews()).toHaveLength(0);
    });

    it("takes a picture that was copied on a web page", () => {
      render(<ChatInput {...defaultProps} />);
      const html = '<meta charset="utf-8"><img src="crab.png" alt="A crab">';
      const textarea = screen.getByPlaceholderText("Send a message...");
      const texts = { "text/html": html };
      expect(paste(textarea, [image("crab")], texts)).toBe(false);
      expect(previews()).toHaveLength(1);
    });

    it("sends a picture without words, but not one that was removed", async () => {
      const { container } = render(<ChatInput {...defaultProps} />);
      expect(screen.getByTitle("Send (Enter)")).toBeDisabled();
      pick(container, image("a"), image("b"));
      fireEvent.click(screen.getAllByRole("button", { name: "×" })[0]);
      send();
      await waitFor(() => expect(mockOnSend).toHaveBeenCalledTimes(1));
      expect(mockOnSend.mock.calls[0].slice(0, 1)).toEqual([" "]);
      expect(mockOnSend.mock.calls[0][2]).toEqual([sent("b")]);
    });

    it("takes five at most, and only types that agents can read", () => {
      const { container } = render(<ChatInput {...defaultProps} />);
      pick(container, ...["a", "b", "c"].map((name) => image(name)));
      pick(container, ...["d", "e", "f"].map((name) => image(name)));
      expect(previews()).toHaveLength(5);
      pick(container, image("g", "image/tiff"));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Unsupported file type: image/tiff",
      );
    });
  });
});
