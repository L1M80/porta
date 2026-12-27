import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ItemCard, ReasoningCard } from "../components/ItemCards";
import type { AgentMessageItem, CommandItem, ToolItem } from "../contract";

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
      { id: "deny", intent: "deny", label: "Deny" },
      { id: "allow", intent: "allow", label: "Allow" },
    ],
  },
};
const request = () =>
  screen.queryByRole("group", { name: "Run this command?" });

describe("ItemCard", () => {
  it("shows a command as its request, but only while it waits", async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <ItemCard item={command} onRespond={onRespond} />,
    );
    expect(request()).toHaveTextContent("npm install");
    expect(request()).toHaveTextContent("/app");
    await userEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("command-1", {
      optionId: "allow",
    });

    rerender(
      <ItemCard
        item={{ ...command, status: "running" }}
        onRespond={onRespond}
      />,
    );
    expect(request()).toBeNull();
    expect(screen.getByText("npm install")).toBeInTheDocument();
  });

  it("offers nothing where nobody can answer", () => {
    render(<ItemCard item={command} />);

    expect(request()).toHaveTextContent("Answer this in the agent's own app.");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("gives every tool a line, and says there what went wrong", () => {
    const calls: ToolItem[] = [
      { kind: "tool", category: "read", summary: "Read `a.ts`" },
      { kind: "tool", category: "web", summary: "Searched", status: "failed" },
    ];
    render(<ItemCard item={{ kind: "tools", calls }} />);

    const lines = [...document.querySelectorAll(".step-line")];
    expect(lines.map(({ textContent }) => textContent)).toEqual([
      "Read a.ts ",
      "Searched Failed",
    ]);
    expect(lines.every((line) => line.querySelector("svg"))).toBe(true);
    expect(screen.getByText("a.ts").localName).toBe("code");
  });

  it("says what has ended the turn", () => {
    render(<ItemCard item={{ kind: "error", message: "Overloaded" }} />);

    expect(screen.getByText("Overloaded")).toBeInTheDocument();
  });
});

describe("ReasoningCard", () => {
  const reasoning: AgentMessageItem = {
    kind: "agent_message",
    text: "",
    reasoning: "## Inspect **first**\n\nThen patch.",
    reasoningDuration: "3.412s",
  };

  it("shows the beginning, and all of it on request", async () => {
    render(<ReasoningCard item={reasoning} />);
    const line = screen.getByRole("button", { name: /^Thoughts/ });
    expect(line).toHaveTextContent("Thoughts Inspect first Then patch. 3.4s");
    expect(screen.queryByRole("heading")).toBeNull();

    await userEvent.click(line);
    expect(screen.getByRole("heading")).toHaveTextContent("Inspect first");
  });

  it("calls a plan a plan, and opens it while the agent follows it", () => {
    render(<ReasoningCard item={{ ...reasoning, plan: "x" }} isLive />);

    expect(
      screen.getByRole("button", { name: /^Implementation plan.*Live$/ }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it.each([undefined, "", "soon"])(
    "leaves out a duration that it cannot read: %j",
    (reasoningDuration) => {
      render(<ReasoningCard item={{ ...reasoning, reasoningDuration }} />);

      expect(document.querySelector(".step-word")).toBeNull();
    },
  );
});
