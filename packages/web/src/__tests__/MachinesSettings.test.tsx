import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentsApi } from "../api/threads";
import { MachinesSettings } from "../components/MachinesSettings";
import { environment } from "../test/threads";

vi.mock("../api/threads");

const api = vi.mocked(agentsApi);
const laptop = environment({ id: "env_1", name: "laptop", kind: "remote" });

beforeEach(() => {
  vi.resetAllMocks();
  api.environments.mockResolvedValue({ environments: [environment(), laptop] });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("MachinesSettings", () => {
  it("shows how to connect a new machine, with its token", async () => {
    api.addEnvironment.mockResolvedValue({
      environment: laptop,
      token: "secret-token",
    });
    render(<MachinesSettings />);
    await userEvent.type(
      screen.getByLabelText("Add a machine"),
      "laptop{Enter}",
    );

    expect(api.addEnvironment).toHaveBeenCalledWith({ name: "laptop" });
    expect(
      await screen.findByText(/PORTA_CONNECT_TOKEN=secret-token/),
    ).toBeVisible();
    expect(screen.getByText("pnpm connect")).toBeVisible();
    expect(screen.getByLabelText("Add a machine")).toHaveValue("");
  });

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
        environment({ ...laptop, connected: false }),
      ],
    });
    render(<MachinesSettings />);

    expect(await screen.findByText("codex 1.2: Ready")).toBeVisible();
    expect(screen.getByText("claude: Sign in first.")).toBeVisible();
    expect(screen.getByText("Not connected")).toBeVisible();
  });

  it("says for each machine how to switch on more agents", async () => {
    const [codex] = environment().agents;
    const agents = [{ ...codex, adapterId: "antigravity" }];
    const agentsOff = [
      { adapterId: "codex", name: "Codex" },
      { adapterId: "claude-code", name: "Claude Code" },
    ];
    const other = { kind: "remote", agents, agentsOff } as const;
    api.environments.mockResolvedValue({
      environments: [
        environment(),
        environment({ ...laptop, ...other }),
        environment({ id: "env_2", connected: false, ...other }),
      ],
    });
    render(<MachinesSettings />);
    const hint = await screen.findByText(/are off/);
    expect(hint).toHaveTextContent(
      "Codex and Claude Code are off. To use them, add PORTA_AGENTS=antigravity,codex,claude-code to the .env file of Porta on their machine, and restart it.",
    );
    expect(hint.closest(".settings-row")).toHaveTextContent("laptop");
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

  it("removes a machine only after a confirmation, and never this one", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<MachinesSettings />);
    // The machine next to the server has no such button.
    const remove = await screen.findByRole("button", { name: "Remove" });
    await userEvent.click(remove);
    expect(confirm).toHaveBeenCalledWith(
      "Remove laptop? Its token stops working. Its agents can no longer answer in their threads, even if you add the machine again. You then have to invite them again.",
    );
    expect(api.removeEnvironment).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await userEvent.click(remove);
    expect(api.removeEnvironment).toHaveBeenCalledWith("env_1");
  });

  it("says why machines are missing", async () => {
    const problem = "Porta cannot read /home/me/.porta/environments.json.";
    api.environments.mockResolvedValue({
      environments: [environment()],
      problem,
    });
    render(<MachinesSettings />);
    expect(await screen.findByRole("alert")).toHaveTextContent(problem);
    expect(screen.getByText("desktop")).toBeVisible();
  });

  it("says when a machine could not be added", async () => {
    api.addEnvironment.mockRejectedValue(new Error("This name is taken."));
    render(<MachinesSettings />);
    await userEvent.type(
      screen.getByLabelText("Add a machine"),
      "laptop{Enter}",
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This name is taken.",
    );
    expect(screen.queryByText(/PORTA_CONNECT_TOKEN/)).toBeNull();
  });
});
