import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { SubagentCard } from "../components/ItemCards";
import type { ItemStatus, SubagentItem } from "../contract";

const reviewers = (status: ItemStatus = "done"): SubagentItem => ({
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
});

describe("SubagentCard", () => {
  it("separates the status of the call from the state of each child", () => {
    const item = reviewers("done");
    item.agents[0].id = "a";
    item.agents[0].status = "running";
    item.agents[1].id = "b";
    render(<SubagentCard item={item} />);
    expect(screen.getByText("Call finished")).toBeInTheDocument();
    expect(screen.getByTitle("a")).toHaveTextContent("Running");
    expect(screen.getByTitle("b")).toHaveTextContent("Unknown");
    expect(screen.queryByText("Done")).not.toBeInTheDocument();
  });

  it("shows every subagent, and every instruction on request", async () => {
    render(<SubagentCard item={reviewers()} />);

    expect(screen.getByText("Running two reviews")).toBeInTheDocument();
    expect(screen.getByText("Integration Reviewer")).toBeInTheDocument();
    expect(screen.getByText("general-purpose")).toBeInTheDocument();
    expect(screen.getByText("MODEL_TIER_PRO")).toBeInTheDocument();
    expect(screen.getByText("Security Reviewer")).toBeInTheDocument();
    expect(screen.getByText("research")).toBeInTheDocument();
    expect(
      screen.queryByText("Review the integration"),
    ).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: /2 Subagents Invoked/ }),
    );

    expect(screen.getAllByText("Instructions:")).toHaveLength(2);
    expect(screen.getByText("Review the integration")).toBeInTheDocument();
    expect(screen.getByText("Review security boundaries")).toBeInTheDocument();
  });

  it.each([
    ["pending", "Pending", "cmd-wait"],
    ["failed", "Failed", "cmd-fail"],
    ["canceled", "Canceled", "cmd-fail"],
    ["interrupted", "Interrupted", "cmd-fail"],
    ["done", "Done", "cmd-ok"],
  ] as const)("shows the state %s", (status, word, className) => {
    render(<SubagentCard item={reviewers(status)} />);

    const card = screen.getByText(word).closest(".step-card");
    expect(card).toHaveClass("subagent-card", className);
  });

  it("has nothing to open when there is no more to say", () => {
    const { agents, ...item } = reviewers();
    render(
      <SubagentCard
        item={{
          ...item,
          agents: agents.map((agent) => ({ ...agent, details: [] })),
        }}
      />,
    );

    expect(screen.queryByTitle(/Toggle/)).not.toBeInTheDocument();
    expect(screen.queryByText("▾")).not.toBeInTheDocument();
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
