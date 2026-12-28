import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { FolderSelect } from "../components/FolderSelect";
import { choose, list, offered } from "../test/select";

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
const pathInput = () =>
  screen.queryByRole("textbox", { name: "Path of the folder" });
const shownPath = () => document.querySelector(".folder-path")?.textContent;

describe("FolderSelect", () => {
  it("shows which one of two folders with the same name was chosen", async () => {
    open();
    expect(list("Workspace")).toHaveTextContent("Project");
    await userEvent.click(list("Workspace"));
    expect(offered()).toEqual([
      "porta/work/porta",
      "website",
      "porta/work/worktrees/porta",
      "Other folder…",
    ]);
    await userEvent.keyboard("{Escape}");

    await choose("Workspace", "porta/work/worktrees/porta");
    expect(list("Workspace")).toHaveTextContent(/^porta/);
    expect(shownPath()).toBe("/work/worktrees/porta");
    expect(pathInput()).toBeNull();
    // The name alone says it.
    await choose("Workspace", "website");
    expect(list("Workspace")).toHaveTextContent(/^website/);
    expect(shownPath()).toBeUndefined();
  });

  it("takes the path of any other folder", async () => {
    open("/work/porta");
    await choose("Workspace", "Other folder…");
    expect(pathInput()).toHaveValue("");
    await userEvent.type(pathInput()!, "/srv/api");
    expect(list("Workspace")).toHaveTextContent("Other folder…");
    expect(shownPath()).toBeUndefined();

    await choose("Workspace", "website");
    expect(pathInput()).toBeNull();
    expect(list("Workspace")).toHaveTextContent(/^website/);
  });

  it("shows a folder that is not in the list like any other, and lets it be changed", async () => {
    open("/srv/api");
    expect(list("Workspace")).toHaveTextContent("api");
    expect(shownPath()).toBe("/srv/api");
    expect(pathInput()).toBeNull();

    await choose("Workspace", "Other folder…");
    await userEvent.type(pathInput()!, "/v2");
    expect(pathInput()).toHaveValue("/srv/api/v2");
  });
});
