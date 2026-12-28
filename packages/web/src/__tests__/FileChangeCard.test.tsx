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
  it("shows the size of the change, the file and what it is for", () => {
    render(<FileChangeCard item={change} />);

    const parts = screen.getByRole("button").children;
    expect([...parts].map(({ textContent }) => textContent)).toEqual([
      "",
      "+2-1",
      "main.ts",
      "Rename the helper",
      "▾",
    ]);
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

  it("has nothing to open without a diff", () => {
    render(<FileChangeCard item={{ ...change, diff: undefined }} />);

    expect(screen.getByText("+0")).toBeInTheDocument();
    expect(screen.queryByTitle(/Toggle/)).not.toBeInTheDocument();
    expect(screen.queryByText("▾")).not.toBeInTheDocument();
  });

  it("says when the change was not made", () => {
    render(<FileChangeCard item={{ ...change, status: "failed" }} />);

    const card = screen.getByText("Failed").closest(".step-card");
    expect(card).toHaveClass("cmd-fail");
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
