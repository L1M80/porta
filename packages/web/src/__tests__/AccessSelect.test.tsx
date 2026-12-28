import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccessSelect } from "../components/AccessSelect";
import type { AccessLevel, AgentInfo } from "../contract";
import { choose, list, offered } from "../test/select";
import { environment } from "../test/threads";

const [codex] = environment().agents;
const onChange = vi.fn();
const show = (agent: AgentInfo | undefined, value?: AccessLevel) =>
  render(<AccessSelect agent={agent} value={value} onChange={onChange} />);

beforeEach(() => vi.resetAllMocks());

describe("AccessSelect", () => {
  it("offers what the agent offers, and begins with its first level", async () => {
    show(codex);
    expect(list("Access")).toHaveTextContent("Ask first");
    await userEvent.click(list("Access"));
    expect(offered()).toEqual([
      "Ask firstBefore any change",
      "Edit filesWithout asking",
      "Full accessEverything",
    ]);
    await userEvent.keyboard("{Escape}");
    await choose("Access", "Edit files");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("edit");
  });

  it("does not take Full access as a default", () => {
    const { capabilities } = codex;
    const accessLevels = [...capabilities.accessLevels].reverse();
    show({ ...codex, capabilities: { ...capabilities, accessLevels } });
    expect(list("Access")).toHaveTextContent("Edit files");
  });

  it("lets someone using Full access find Auto by either name", async () => {
    const auto = {
      level: "auto" as const,
      name: "Approve for me",
      description: "Review actions automatically",
    };
    const capabilities = {
      ...codex.capabilities,
      accessLevels: [auto, ...codex.capabilities.accessLevels],
    };
    const agent = { ...codex, capabilities };
    const { rerender } = show(agent, "full");
    expect(list("Access")).toHaveTextContent("Full access");
    await userEvent.click(list("Access"));
    const option = screen.getByRole("option", { name: /Auto.*Approve for me/ });
    await userEvent.click(option);
    expect(onChange).toHaveBeenCalledExactlyOnceWith("auto");
    rerender(<AccessSelect agent={agent} value="auto" onChange={onChange} />);
    expect(list("Access")).toHaveTextContent("Auto");
    expect(auto.name).toBe("Approve for me");
  });

  it("does not show a level that the agent does not have", () => {
    show(codex, "plan");
    expect(list("Access")).toHaveTextContent("Ask first");
  });

  it("asks before the agent may do everything", async () => {
    show(codex);
    const answer = async (name: string) => {
      await choose("Access", "Full access");
      const dialog = screen.getByRole("dialog", {
        name: "Turn on Full Access?",
      });
      expect(dialog).toHaveTextContent("codex will be able to run commands");
      await userEvent.click(within(dialog).getByRole("button", { name }));
      expect(screen.queryByRole("dialog")).toBeNull();
    };
    await answer("Cancel");
    expect(onChange).not.toHaveBeenCalled();
    await answer("Confirm");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("full");
  });

  it("offers nothing while Porta does not know the agent", () => {
    show(undefined);
    expect(list("Access")).toHaveTextContent("Access");
    expect(list("Access")).toBeEnabled();
  });
});
