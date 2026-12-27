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
    title: "Started 2 subagents",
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
        details: [
          { label: "Instructions", text: "Review security boundaries" },
        ],
      },
    ],
  };
}

describe("SubagentCard", () => {
  it("shows every subagent and all about it on request", async () => {
    render(<SubagentCard item={reviewers()} />);

    const line = screen.getByRole("button", { name: /Started 2 subagents/ });
    expect(line).toHaveTextContent("Running two reviews");
    expect(line).toHaveTextContent("Done");
    expect(screen.queryByText("Security Reviewer")).not.toBeInTheDocument();

    await userEvent.click(line);

    expect(screen.getByText("Integration Reviewer")).toBeInTheDocument();
    expect(screen.getByText("general-purpose")).toBeInTheDocument();
    expect(screen.getByText("MODEL_TIER_PRO")).toBeInTheDocument();
    expect(screen.getByText("Review the integration")).toBeInTheDocument();
    expect(screen.getByText("Security Reviewer")).toBeInTheDocument();
    expect(screen.getByText("Review security boundaries")).toBeInTheDocument();
  });

  it("names the subagents where nothing else says what they do", () => {
    const { description, ...item } = reviewers();
    expect(description).toBeDefined();
    render(<SubagentCard item={item} />);

    expect(screen.getByRole("button")).toHaveTextContent(
      "Integration Reviewer, Security Reviewer",
    );
  });

  it("is one line when there is no more to say", () => {
    render(
      <SubagentCard
        item={{
          kind: "subagent",
          action: "invoke",
          title: "Reviewer",
          agents: [{ role: "reviewer", typeName: "general", details: [] }],
        }}
      />,
    );

    // The title says already who it is.
    expect(document.body).toHaveTextContent(/^Reviewer$/);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows untrusted labels as text, not as HTML", () => {
    const role = '<img src=x onerror="alert(1)">';
    const { container } = render(
      <SubagentCard
        item={{
          kind: "subagent",
          action: "invoke",
          title: "Started a subagent",
          agents: [{ role, typeName: "subagent", details: [] }],
        }}
      />,
    );

    expect(screen.getByText(role)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });
});
