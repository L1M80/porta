import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Menu } from "../components/ui/Menu";

const onRename = vi.fn();
const onDelete = vi.fn();

/** Opens the menu of a button that stands here, on a screen of 400 × 800. */
async function open(place: Partial<DOMRect> = {}) {
  vi.stubGlobal("innerWidth", 400);
  vi.stubGlobal("innerHeight", 800);
  render(
    <Menu
      label="More options"
      items={[
        { label: "Rename", onClick: onRename },
        { label: "Delete", danger: true, onClick: onDelete },
      ]}
    />,
  );
  const button = screen.getByRole("button", { name: "More options" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  button.getBoundingClientRect = () => ({ ...new DOMRect(), ...place });
  await userEvent.click(button);
  return button;
}
const list = () => screen.queryByRole("dialog", { name: "More options" });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Menu", () => {
  it("does what the human chose, and shuts", async () => {
    const button = await open();
    expect(button).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(
      within(list()!).getByRole("button", { name: "Delete" }),
    );
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onRename).not.toHaveBeenCalled();
    expect(list()).toBeNull();
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("does nothing when the human taps next to it", async () => {
    await open();
    fireEvent.mouseDown(list()!);
    expect(list()).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it.each([
    [
      "below and to the right",
      { top: 100, bottom: 130, left: 20, right: 50 },
      { top: "134px", left: "20px" },
    ],
    [
      "above and to the left",
      { top: 700, bottom: 730, left: 350, right: 380 },
      { bottom: "104px", right: "20px" },
    ],
  ])("opens %s, where there is room", async (_, button, place) => {
    await open(button);
    const { top, bottom, left, right } = list()!.style;
    expect({ top, bottom, left, right }).toEqual({
      top: "",
      bottom: "",
      left: "",
      right: "",
      ...place,
    });
  });
});
