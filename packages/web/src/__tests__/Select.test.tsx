import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "../components/ui/Dialog";
import { Select, type SelectOption } from "../components/ui/Select";
import { choose, list, offered } from "../test/select";

const FRUIT: SelectOption[] = [
  { value: "apple", label: "Apple", note: "red" },
  { value: "pear", label: "Pear", disabled: true },
  { value: "plum", label: "Plum" },
];
const onChange = vi.fn();
const onClose = vi.fn();

function Fruit({ first = "", options = FRUIT }) {
  const [value, setValue] = useState(first);
  return (
    <>
      <textarea aria-label="Message" />
      <Select
        label="Fruit"
        options={options}
        value={value}
        placeholder="Choose one"
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
      />
    </>
  );
}
const isOpen = () => screen.queryByRole("listbox") !== null;
const focused = () => document.activeElement?.firstChild?.textContent;

beforeEach(() => vi.clearAllMocks());

describe("Select", () => {
  it("shows what is chosen, and opens at once to choose something else", async () => {
    render(<Fruit />);
    expect(list("Fruit")).toHaveTextContent("Choose one");
    expect(list("Fruit")).toHaveAttribute("aria-expanded", "false");
    // Nothing is loaded and nothing moves before the list is there.
    fireEvent.click(list("Fruit"));
    expect(list("Fruit")).toHaveAttribute("aria-expanded", "true");
    expect(offered()).toEqual(["Applered", "Pear", "Plum"]);

    await userEvent.click(screen.getByRole("option", { name: "Plum" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("plum");
    expect(isOpen()).toBe(false);
    expect(list("Fruit")).toHaveTextContent("Plum");
    await userEvent.click(list("Fruit"));
    const selected = screen.getAllByRole("option", { selected: true });
    expect(selected.map(({ textContent }) => textContent)).toEqual(["Plum"]);
  });

  it("does not choose what cannot be had", async () => {
    render(<Fruit />);
    await choose("Fruit", "Pear");
    expect(onChange).not.toHaveBeenCalled();
    expect(isOpen()).toBe(true);
  });

  it.each<[string, () => Promise<void>]>([
    ["on the button", () => userEvent.click(list("Fruit"))],
    [
      "beside the list",
      () => userEvent.click(screen.getByRole("textbox", { name: "Message" })),
    ],
  ])("closes with a tap %s, and changes nothing", async (_, tap) => {
    render(<Fruit first="apple" />);
    await userEvent.click(list("Fruit"));
    await tap();
    expect(isOpen()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaves the window open that it stands in", async () => {
    render(
      <Dialog title="Basket" onClose={onClose}>
        <Fruit />
      </Dialog>,
    );
    const beside = () =>
      userEvent.pointer({
        keys: "[MouseLeft]",
        target: screen.getByRole("dialog"),
      });
    await userEvent.click(list("Fruit"));
    await beside();
    expect(isOpen()).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    await beside();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not take the keyboard away from a text", async () => {
    render(<Fruit />);
    const text = screen.getByRole("textbox", { name: "Message" });
    await userEvent.type(text, "Hello");
    await choose("Fruit", "Plum");
    expect(text).toHaveFocus();
    await userEvent.keyboard(" there");
    expect(text).toHaveValue("Hello there");
  });

  it("can be used with a keyboard", async () => {
    render(<Fruit first="apple" />);
    list("Fruit").focus();
    await userEvent.keyboard("{Enter}");
    expect(focused()).toBe("Apple");
    // What cannot be chosen is left out, and the end leads to the beginning.
    await userEvent.keyboard("{ArrowDown}");
    expect(focused()).toBe("Plum");
    await userEvent.keyboard("{ArrowDown}");
    expect(focused()).toBe("Apple");
    await userEvent.keyboard("{ArrowUp}{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("plum");
    expect(isOpen()).toBe(false);
    expect(list("Fruit")).toHaveFocus();

    await userEvent.keyboard("{Enter}{ArrowUp}{Escape}");
    expect(isOpen()).toBe(false);
    expect(list("Fruit")).toHaveFocus();
    await userEvent.keyboard("{Enter}{Tab}");
    expect(isOpen()).toBe(false);
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("names the groups that options belong to", async () => {
    const options = [
      { value: "", label: "None" },
      { value: "plum", label: "Plum", group: "Here" },
      { value: "fig", label: "Fig", group: "Elsewhere" },
    ];
    render(<Fruit options={options} />);
    expect(list("Fruit")).toHaveTextContent("None");
    await userEvent.click(list("Fruit"));
    const groups = screen.getAllByRole("group");
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
      "Here",
      "Elsewhere",
    ]);
    expect(offered()).toEqual(["None", "Plum", "Fig"]);
  });
});
