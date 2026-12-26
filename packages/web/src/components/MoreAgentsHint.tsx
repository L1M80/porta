import type { EnvironmentInfo } from "../contract";
import { agentsSetting, LOCAL_ANTIGRAVITY } from "../utils/agents";

interface Props {
  environments: EnvironmentInfo[];
}

/** Says where Codex and Claude Code are, unless there is another agent already. */
export function MoreAgentsHint({ environments }: Props) {
  const agents = environments.flatMap((environment) => environment.agents);
  const isAlone = agents.every(
    ({ adapterId }) => adapterId === LOCAL_ANTIGRAVITY.adapterId,
  );
  // An older server names none, because it does not have them.
  const machine = environments.find(({ agentsOff }) => agentsOff?.length);
  if (!machine?.agentsOff || !isAlone) return null;
  const names = machine.agentsOff.map(({ name }) => name);
  const ids = machine.agentsOff.map(({ adapterId }) => adapterId);
  return (
    <p className="thread-hint">
      {new Intl.ListFormat("en").format(names)} are off. To use them, add{" "}
      <code>{agentsSetting(machine, ...ids)}</code> to the .env file of Porta on
      their machine, and restart it.
    </p>
  );
}
