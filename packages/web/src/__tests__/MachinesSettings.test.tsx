import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentsApi } from "../api/threads";
import { MachinesSettings } from "../components/MachinesSettings";
import { environment } from "../test/threads";

vi.mock("../api/threads");

const api = vi.mocked(agentsApi);

beforeEach(() => {
  vi.resetAllMocks();
});

describe("MachinesSettings", () => {
  it("says why an agent cannot be used", async () => {
    const [codex, claude] = environment().agents;
    api.environments.mockResolvedValue({
      environments: [
        environment({
          agents: [
            { ...codex, version: "1.2" },
            { ...claude, state: "unavailable", detail: "Sign in first." },
          ],
        }),
      ],
    });
    render(<MachinesSettings />);

    expect(await screen.findByText("codex 1.2: Ready")).toBeVisible();
    expect(screen.getByText("claude: Sign in first.")).toBeVisible();
    expect(screen.queryByText(/PORTA_AGENTS=/)).toBeNull();
  });

  it("says how to switch on more agents", async () => {
    const [codex] = environment().agents;
    const agents = [{ ...codex, adapterId: "antigravity" }];
    const agentsOff = [
      { adapterId: "codex", name: "Codex" },
      { adapterId: "claude-code", name: "Claude Code" },
    ];
    api.environments.mockResolvedValue({
      environments: [environment({ agents, agentsOff })],
    });
    render(<MachinesSettings />);

    expect(await screen.findByText(/are off/)).toHaveTextContent(
      "Codex and Claude Code are off. To use them, add PORTA_AGENTS=antigravity,codex,claude-code to the .env file of Porta on their machine, and restart it.",
    );
  });

  it("advises nothing to an older server, which does not have them", async () => {
    const [codex] = environment().agents;
    const agents = [{ ...codex, adapterId: "antigravity" }];
    api.environments.mockResolvedValue({
      environments: [environment({ agents })],
    });
    render(<MachinesSettings />);

    expect(await screen.findByText("codex: Ready")).toBeVisible();
    expect(screen.queryByText(/PORTA_AGENTS=/)).toBeNull();
  });
});
