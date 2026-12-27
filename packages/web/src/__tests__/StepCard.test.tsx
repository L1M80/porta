import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { IconList } from "../components/Icons";
import { StepCard } from "../components/StepCard";

const plan = (opens?: boolean) => (
  <StepCard icon={IconList} copy="the plan" details="All of it" opens={opens}>
    Plan
  </StepCard>
);
const line = () => screen.getByRole("button", { name: "Plan" });
const isOpen = () => screen.queryByText("All of it") !== null;

describe("StepCard", () => {
  it("opens and shuts with one button, and copies with another", async () => {
    const user = userEvent.setup();
    render(plan());
    expect(line()).toHaveAttribute("aria-expanded", "false");

    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe("the plan");
    expect(isOpen()).toBe(false);

    await user.click(line());
    expect(line()).toHaveAttribute("aria-expanded", "true");
    expect(isOpen()).toBe(true);
    await user.click(line());
    expect(isOpen()).toBe(false);
  });

  it("is no button when there is nothing to open", () => {
    render(<StepCard icon={IconList}>Plan</StepCard>);

    expect(screen.getByText("Plan")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("opens by itself, and stays open afterwards", () => {
    const { rerender } = render(plan(false));
    expect(isOpen()).toBe(false);

    rerender(plan(true));
    expect(isOpen()).toBe(true);
    rerender(plan(false));
    expect(isOpen()).toBe(true);
  });

  it("does not open again what the reader has shut", async () => {
    const { rerender } = render(plan(true));
    await userEvent.click(line());

    rerender(plan(true));
    expect(isOpen()).toBe(false);
  });
});
