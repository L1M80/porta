import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Lightbox } from "../components/Lightbox";

const onClose = vi.fn();
const picture = () => screen.getByRole("img", { name: "Expanded" });

/** A finger pulls the picture this far down. */
function pull(distance: number) {
  const at = (clientY: number) => ({ touches: [{ clientY }] });
  fireEvent.touchStart(picture(), at(100));
  fireEvent.touchMove(picture(), at(100 + distance));
  fireEvent.touchEnd(picture());
}

beforeEach(() => {
  vi.clearAllMocks();
  render(<Lightbox src="data:image/png;base64,aW1n" onClose={onClose} />);
});

describe("Lightbox", () => {
  it("closes with its button and with a tap next to the picture", async () => {
    await userEvent.click(picture());
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(picture().parentElement!);
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("does not close with two fingers, which want to look closer", () => {
    const touches = (...places: number[]) => ({
      touches: places.map((clientY) => ({ clientY })),
    });
    fireEvent.touchStart(picture(), touches(100));
    fireEvent.touchStart(picture(), touches(100, 300));
    fireEvent.touchMove(picture(), touches(300, 500));
    fireEvent.touchEnd(picture());
    // The other one is still there.
    fireEvent.touchMove(picture(), touches(500));
    fireEvent.touchEnd(picture());
    expect(onClose).not.toHaveBeenCalled();
    pull(200);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes with a swipe down, but not with a short one", () => {
    const { transform } = picture().style;
    pull(60);
    expect(onClose).not.toHaveBeenCalled();
    expect(picture().style.transform).toBe(transform);
    pull(-300);
    expect(onClose).not.toHaveBeenCalled();
    pull(200);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
