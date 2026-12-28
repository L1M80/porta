import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ItemCard } from "../components/ItemCards";
import type { CommandItem, ToolItem } from "../contract";

const command: CommandItem = {
  kind: "command",
  status: "waiting",
  command: "npm install",
  cwd: "/app",
  approval: {
    id: "command-1",
    kind: "command",
    title: "Run this command?",
    subject: "npm install",
    cwd: "/app",
    options: [
      { id: "deny", intent: "deny", label: "Reject" },
      { id: "allow", intent: "allow", label: "Approve" },
    ],
  },
};
const approve = () => screen.queryByRole("button", { name: "Approve" });

describe("ItemCard", () => {
  it("lets the reader answer a command, but only while it waits", async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const show = (item: CommandItem) => (
      <ItemCard item={item} onRespond={onRespond} />
    );
    const { rerender } = render(show(command));
    expect(screen.getByText("Waiting for approval")).toBeInTheDocument();
    await userEvent.click(approve()!);
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("command-1", {
      optionId: "allow",
    });

    rerender(show({ ...command, status: "running" }));
    expect(screen.getByText("npm install")).toBeInTheDocument();
    expect(screen.queryByText("Waiting for approval")).toBeNull();
    expect(approve()).toBeNull();
  });

  it("offers no answer where nobody can give one", () => {
    render(<ItemCard item={command} />);

    expect(screen.getByText("npm install")).toBeInTheDocument();
    expect(
      screen.getByText("Answer this in the agent's own app."),
    ).toBeInTheDocument();
    expect(approve()).toBeNull();
  });

  it("gives every tool a line, and says there what went wrong", () => {
    const calls: ToolItem[] = [
      { kind: "tool", category: "read", summary: "Read `a.ts`" },
      { kind: "tool", category: "read", summary: "Read b", status: "failed" },
    ];
    render(<ItemCard item={{ kind: "tools", calls }} />);

    const card = document.querySelector(".info-card")!;
    expect(card.querySelectorAll("br")).toHaveLength(1);
    expect(card).toHaveTextContent(/^Read a\.ts\s*Read b — Failed$/);
    expect(card.querySelectorAll("svg")).toHaveLength(1);
    expect(screen.getByText("a.ts").localName).toBe("code");
  });

  it("says what has ended the turn", () => {
    render(<ItemCard item={{ kind: "error", message: "Overloaded" }} />);

    const card = screen.getByText("Overloaded").closest(".info-card")!;
    expect(card).toHaveClass("failed");
    expect(card.querySelector("svg")).toBeInTheDocument();
  });
});
