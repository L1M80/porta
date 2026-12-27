import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { FolderSelect } from "../components/FolderSelect";

const folders = [
  { name: "porta", path: "/work/porta" },
  { name: "website", path: "/work/website" },
  { name: "porta", path: "/work/worktrees/porta" },
];

function open(first = "") {
  function Form() {
    const [path, setPath] = useState(first);
    return <FolderSelect folders={folders} value={path} onChange={setPath} />;
  }
  render(<Form />);
}
const select = () => screen.getByRole("combobox", { name: "Folder" });
const pathInput = () =>
  screen.queryByRole("textbox", { name: "Path of the folder" });
const shownPath = () => document.querySelector(".folder-path")?.textContent;

describe("FolderSelect", () => {
  it("shows which one of two folders with the same name was chosen", async () => {
    open();
    expect(select()).toHaveDisplayValue("Choose a folder");
    expect(
      within(select())
        .getAllByRole("option")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "Choose a folder",
      "porta (/work/porta)",
      "website",
      "porta (/work/worktrees/porta)",
      "Other folder…",
    ]);

    await userEvent.selectOptions(select(), "website");
    expect(shownPath()).toBe("/work/website");
    expect(pathInput()).toBeNull();
    expect(within(select()).queryByText("Choose a folder")).toBeNull();
  });

  it("takes the path of any other folder", async () => {
    open("/work/porta");
    await userEvent.selectOptions(select(), "Other folder…");
    expect(pathInput()).toHaveValue("");
    await userEvent.type(pathInput()!, "/srv/api");
    expect(select()).toHaveDisplayValue("Other folder…");
    expect(shownPath()).toBeUndefined();

    await userEvent.selectOptions(select(), "website");
    expect(pathInput()).toBeNull();
    expect(shownPath()).toBe("/work/website");
  });

  it("shows a folder that is not in the list like any other, and lets it be changed", async () => {
    open("/srv/api");
    expect(select()).toHaveDisplayValue("api");
    expect(shownPath()).toBe("/srv/api");
    expect(pathInput()).toBeNull();

    await userEvent.selectOptions(select(), "Other folder…");
    await userEvent.type(pathInput()!, "/v2");
    expect(pathInput()).toHaveValue("/srv/api/v2");
  });
});
