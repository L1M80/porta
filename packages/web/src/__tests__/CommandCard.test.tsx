import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { CommandCard } from "../components/CommandCard";

const line = () => screen.getByTitle("Toggle output");

describe("CommandCard", () => {
  it.each([
    [undefined, "chat-block step-card command-card"],
    [0, "chat-block step-card command-card cmd-ok"],
    [1, "chat-block step-card command-card cmd-fail"],
  ])("shows by its color what the exit code %s means", (exitCode, classes) => {
    render(<CommandCard command="npm test" exitCode={exitCode} />);

    const card = screen.getByText("npm test").closest(".step-card")!;
    expect([...card.classList].join(" ")).toBe(classes);
  });

  it("shows where the command runs, and its output on request", async () => {
    render(<CommandCard command="ls" cwd="/work/porta" output="file1.txt" />);
    expect(screen.getByText("/work/porta")).toBeInTheDocument();
    expect(line()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("file1.txt")).not.toBeInTheDocument();

    await userEvent.click(line());
    expect(line()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("file1.txt")).toBeInTheDocument();

    await userEvent.click(line());
    expect(screen.queryByText("file1.txt")).not.toBeInTheDocument();
  });

  it("has nothing to open without an output", () => {
    render(<CommandCard command="ls" output="" />);

    expect(screen.queryByTitle(/Toggle/)).not.toBeInTheDocument();
    expect(screen.queryByText("▾")).not.toBeInTheDocument();
  });

  it.each([
    ["file1.txt", "$ ls\nfile1.txt"],
    [undefined, "$ ls"],
  ])("copies the command with its output: %s", async (output, copied) => {
    const user = userEvent.setup();
    render(<CommandCard command="ls" output={output} />);

    await user.click(screen.getByRole("button", { name: "Copy" }));

    expect(await navigator.clipboard.readText()).toBe(copied);
  });

  it("says when the command did not get to its end", () => {
    render(<CommandCard command="npm install" status="canceled" />);

    expect(screen.getByText("Canceled")).toBeInTheDocument();
  });
});
