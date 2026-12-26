import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { FileChangeCard } from "../components/ItemCards";
import type { FileChangeItem } from "../contract";

const change: FileChangeItem = {
  kind: "file_change",
  description: "Rename the helper",
  operation: "edit",
  path: "file:///work/porta/src/main.ts",
  diff: [
    { type: "hunk", text: "-1,2 +1,3" },
    { type: "context", text: "import x;" },
    { type: "remove", text: "old();" },
    { type: "add", text: "renamed();" },
    { type: "add", text: "extra();" },
  ],
};

describe("FileChangeCard", () => {
  it("shows the file, the description and the size of the change", () => {
    render(<FileChangeCard item={change} />);

    expect(screen.getByText("main.ts")).toBeInTheDocument();
    expect(screen.getByText("Rename the helper")).toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(screen.getByText("-1")).toBeInTheDocument();
  });

  it("opens the diff under the full path", async () => {
    const { container } = render(<FileChangeCard item={change} />);
    expect(screen.queryByText("renamed();")).not.toBeInTheDocument();

    await userEvent.click(screen.getByTitle("Toggle diff"));

    expect(screen.getByText("/work/porta/src/main.ts")).toBeInTheDocument();
    expect(
      [...container.querySelectorAll(".diff-line")].map((line) => [
        line.className.trim(),
        line.textContent,
      ]),
    ).toEqual([
      ["diff-line diff-hunk", "@@-1,2 +1,3"],
      ["diff-line", " import x;"],
      ["diff-line diff-del", "-old();"],
      ["diff-line diff-add", "+renamed();"],
      ["diff-line diff-add", "+extra();"],
    ]);
  });

  it("has nothing to open without a diff", async () => {
    render(
      <FileChangeCard item={{ kind: "file_change", description: "Move" }} />,
    );

    await userEvent.click(screen.getByRole("button"));

    expect(screen.queryByTitle("Toggle diff")).not.toBeInTheDocument();
    expect(screen.getByText("+0")).toBeInTheDocument();
  });

  it.each([
    ["/work/porta/a.ts", "a.ts"],
    ["C:\\work\\porta\\a.ts", "a.ts"],
    ["a.ts", "a.ts"],
  ])("names the file of %s", (path, name) => {
    render(<FileChangeCard item={{ ...change, path }} />);

    expect(screen.getByText(name)).toBeInTheDocument();
  });
});
