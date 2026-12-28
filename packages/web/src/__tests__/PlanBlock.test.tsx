import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { PlanBlock } from "../components/PlanBlock";

const thoughts = {
  text: "## Inspect **first**\n\nThen patch.",
  duration: "3.412s",
  isPlan: false,
};
const block = () => screen.getByText("Inspect").closest("details")!;
const line = () => block().querySelector("summary")!;

describe("PlanBlock", () => {
  it("opens and shuts the thoughts, which are formatted text", async () => {
    render(<PlanBlock thoughts={thoughts} />);
    expect(block().open).toBe(false);
    expect(line()).toHaveTextContent("Thoughts3.4sView");
    expect(screen.getByRole("heading", { hidden: true })).toHaveTextContent(
      "Inspect first",
    );

    await userEvent.click(line());
    expect(block().open).toBe(true);
    expect(line()).toHaveTextContent("Hide");

    await userEvent.click(line());
    expect(block().open).toBe(false);
  });

  it("is open while the agent follows the plan, and the reader can shut it", async () => {
    const plan = { ...thoughts, isPlan: true };
    const { rerender } = render(<PlanBlock thoughts={plan} isLive />);
    expect(block().open).toBe(true);
    expect(line()).toHaveTextContent("Live implementation planLive3.4sHide");

    await userEvent.click(line());
    rerender(<PlanBlock thoughts={{ ...plan, duration: "4s" }} isLive />);
    expect(block().open).toBe(false);

    rerender(<PlanBlock thoughts={plan} />);
    expect(line()).toHaveTextContent("Implementation plan3.4sView");
  });

  it("copies the text as it was written", async () => {
    const user = userEvent.setup();
    render(<PlanBlock thoughts={thoughts} isLive />);

    await user.click(screen.getByRole("button", { name: "Copy thoughts" }));

    expect(await navigator.clipboard.readText()).toBe(thoughts.text);
  });

  it.each([undefined, "", "soon"])(
    "leaves out a duration that it cannot read: %j",
    (duration) => {
      render(<PlanBlock thoughts={{ ...thoughts, duration }} />);

      expect(line()).toHaveTextContent(/^ThoughtsView$/);
    },
  );
});
