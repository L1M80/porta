import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Menu } from "../components/ui/Menu";

const onRename = vi.fn();
const onDelete = vi.fn();
const onClickAround = vi.fn();

const button = () => screen.getByRole("button", { name: "More options" });
const entry = (name: string) => screen.queryByRole("button", { name });

async function open() {
  render(
    <div onClick={onClickAround}>
      <Menu
        label="More options"
        items={[
          { label: "Rename", onClick: onRename },
          { label: "Delete", onClick: onDelete },
        ]}
      />
    </div>,
  );
  expect(button()).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(button());
  expect(button()).toHaveAttribute("aria-expanded", "true");
  expect(entry("Delete")).toBeVisible();
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Menu", () => {
  it("does what the human chose, and nothing around it", async () => {
    await open();
    await userEvent.click(entry("Delete")!);
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onRename).not.toHaveBeenCalled();
    expect(onClickAround).not.toHaveBeenCalled();
    expect(entry("Delete")).toBeNull();
    expect(button()).toHaveAttribute("aria-expanded", "false");
  });

  it.each([
    ["its button again", () => userEvent.click(button())],
    ["next to it", () => fireEvent.pointerDown(document.body)],
    ["Escape", () => userEvent.keyboard("{Escape}")],
  ])("shuts without doing anything: %s", async (_, act) => {
    await open();
    await act();
    expect(entry("Delete")).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();
  });
});
