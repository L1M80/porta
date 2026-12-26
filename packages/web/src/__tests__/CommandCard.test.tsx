import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CommandCard } from "../components/ItemCards";
import type { CommandItem } from "../contract";

const waitingCommand: CommandItem = {
  kind: "command",
  status: "waiting",
  command: "npm install",
  cwd: "/app",
  approval: {
    id: "command-1",
    kind: "command",
    title: "Run this command?",
    subject: "npm install",
    options: [
      { id: "deny", intent: "deny", label: "Reject" },
      { id: "allow", intent: "allow", label: "Approve" },
    ],
  },
};

describe("CommandCard", () => {
  it("offers the server's options while the command waits", () => {
    render(<CommandCard item={waitingCommand} onRespond={vi.fn()} />);

    expect(screen.getByText("npm install")).toBeInTheDocument();
    expect(screen.getByText("/app")).toBeInTheDocument();
    expect(screen.getByText("Waiting for approval")).toBeInTheDocument();
    expect(screen.getByText("Reject")).toHaveClass("reject");
    expect(screen.getByText("Approve")).toHaveClass("approve");
  });

  it("offers nothing once the command runs", () => {
    render(
      <CommandCard
        item={{ ...waitingCommand, status: "running" }}
        onRespond={vi.fn()}
      />,
    );

    expect(screen.queryByText("Approve")).not.toBeInTheDocument();
    expect(screen.queryByText("Waiting for approval")).not.toBeInTheDocument();
  });

  it("offers nothing without a handler", () => {
    render(<CommandCard item={waitingCommand} />);

    expect(screen.queryByText("Approve")).not.toBeInTheDocument();
  });

  it.each([
    ["Approve", "allow"],
    ["Reject", "deny"],
  ])("sends %s once and hides the buttons", async (label, optionId) => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    render(<CommandCard item={waitingCommand} onRespond={onRespond} />);

    await userEvent.dblClick(screen.getByText(label));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({ optionId });
    expect(screen.queryByText("Approve")).not.toBeInTheDocument();
    expect(screen.queryByText("Reject")).not.toBeInTheDocument();
  });

  it.each(["Approve", "Reject"])(
    "lets the reader try again after %s failed",
    async (label) => {
      const onRespond = vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValue(undefined);
      render(<CommandCard item={waitingCommand} onRespond={onRespond} />);

      await userEvent.click(screen.getByText(label));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Could not send your answer. offline",
      );

      await userEvent.click(screen.getByText(label));
      expect(onRespond).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );

  it.each([
    [undefined, []],
    [0, ["cmd-ok"]],
    [1, ["cmd-fail"]],
  ])("marks the exit code %s", (exitCode, classNames) => {
    const { container } = render(
      <CommandCard item={{ kind: "command", command: "npm test", exitCode }} />,
    );

    const { classList } = container.firstElementChild!;
    expect(
      [...classList].filter((className) => className.startsWith("cmd-")),
    ).toEqual(classNames);
  });

  it("shows the output on request and copies it with the command", async () => {
    const user = userEvent.setup();
    render(
      <CommandCard
        item={{ kind: "command", command: "ls", output: "file1.txt" }}
      />,
    );
    expect(screen.queryByText("file1.txt")).not.toBeInTheDocument();

    await user.click(screen.getByTitle("Toggle output"));
    expect(screen.getByText("file1.txt")).toBeInTheDocument();

    await user.click(screen.getByTitle("Copy"));
    expect(await navigator.clipboard.readText()).toBe("$ ls\nfile1.txt");
  });
});
