import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { CommandCard } from "../components/ItemCards";

describe("CommandCard", () => {
  it.each([
    [undefined, null],
    [0, null],
    [1, "Exit code 1"],
  ])("says what the exit code %s means", (exitCode, text) => {
    render(
      <CommandCard item={{ kind: "command", command: "npm test", exitCode }} />,
    );

    expect(screen.queryByText(/exit code/i)?.textContent ?? null).toBe(text);
  });

  it("shows folder and output on request, and copies the output with the command", async () => {
    const user = userEvent.setup();
    render(
      <CommandCard
        item={{
          kind: "command",
          command: "ls",
          cwd: "/work/porta",
          output: "file1.txt",
        }}
      />,
    );
    expect(screen.queryByText("file1.txt")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "ls" }));
    expect(screen.getByText("/work/porta")).toBeInTheDocument();
    expect(screen.getByText("file1.txt")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe("$ ls\nfile1.txt");
  });

  it.each(["cat <<EOF\nHello\nEOF", `echo ${"a".repeat(120)}`])(
    "opens to show all of a long command: %j",
    (command) => {
      render(<CommandCard item={{ kind: "command", command }} />);

      expect(screen.getByRole("button", { expanded: false })).toHaveTextContent(
        command.split("\n")[0],
      );
    },
  );
});
