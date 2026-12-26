import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { SubagentCard } from "../components/ItemCards";
import type { ItemStatus, SubagentItem } from "../contract";

function reviewers(status: ItemStatus = "done"): SubagentItem {
  return {
    kind: "subagent",
    status,
    action: "invoke",
    title: "2 Subagents Invoked",
    description: "Running two reviews",
    agents: [
      {
        role: "Integration Reviewer",
        typeName: "general-purpose",
        model: "MODEL_TIER_PRO",
        details: [{ label: "Instructions", text: "Review the integration" }],
      },
      {
        role: "Security Reviewer",
        typeName: "research",
        details: [{ label: "Instructions", text: "Review security boundaries" }],
      },
    ],
  };
}

describe("SubagentCard", () => {
  it("shows every subagent and opens every detail", async () => {
    render(<SubagentCard item={reviewers()} />);

    expect(screen.getByText("invoke")).toBeInTheDocument();
    expect(screen.getByText("Running two reviews")).toBeInTheDocument();
    expect(screen.getByText("Integration Reviewer")).toBeInTheDocument();
    expect(screen.getByText("MODEL_TIER_PRO")).toBeInTheDocument();
    expect(screen.getByText("Security Reviewer")).toBeInTheDocument();
    expect(screen.queryByText("Review the integration")).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: /2 Subagents Invoked/i }),
    );

    expect(screen.getByText("Review the integration")).toBeInTheDocument();
    expect(screen.getByText("Review security boundaries")).toBeInTheDocument();
  });

  it("has nothing to open without details", () => {
    render(
      <SubagentCard
        item={{
          kind: "subagent",
          action: "manage",
          title: "List Subagents",
          agents: [{ role: "list", typeName: "manage", details: [] }],
        }}
      />,
    );

    expect(screen.getByRole("button")).not.toHaveAttribute("aria-expanded");
  });

  it.each([
    ["pending", "Pending", "cmd-wait"],
    ["running", "Running", "cmd-wait"],
    ["failed", "Failed", "cmd-fail"],
    ["canceled", "Canceled", "cmd-fail"],
    ["interrupted", "Interrupted", "cmd-fail"],
    ["done", "Done", "cmd-ok"],
  ] as const)("shows the status %s", (status, label, className) => {
    const { container } = render(<SubagentCard item={reviewers(status)} />);

    expect(screen.getByText(label)).toBeInTheDocument();
    expect(container.firstElementChild).toHaveClass(className);
  });

  it("shows untrusted labels as text, not as HTML", () => {
    const role = '<img src=x onerror="alert(1)">';
    const { container } = render(
      <SubagentCard
        item={{
          kind: "subagent",
          action: "invoke",
          title: "Subagent Invoked",
          agents: [{ role, typeName: "subagent", details: [] }],
        }}
      />,
    );

    expect(screen.getByText(role)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });
});
