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

    expect(screen.getByRole("button")).toHaveTextContent(
      "main.ts +2 −1 Rename the helper",
    );
  });

  it("opens the diff under the full path", async () => {
    const { container } = render(<FileChangeCard item={change} />);
    expect(screen.queryByText("renamed();")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button"));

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

  it("does not count lines that it does not know", async () => {
    render(<FileChangeCard item={{ ...change, diff: undefined }} />);
    expect(screen.queryByText("+0")).not.toBeInTheDocument();

    // Two files can have the same name.
    await userEvent.click(screen.getByRole("button"));
    expect(screen.getByText("/work/porta/src/main.ts")).toBeInTheDocument();
  });

  it("has nothing to open when there is no more to see", () => {
    render(
      <FileChangeCard item={{ kind: "file_change", description: "Move" }} />,
    );

    expect(screen.getByText("Move")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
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
