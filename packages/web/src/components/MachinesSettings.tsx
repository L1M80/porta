import { agentsApi } from "../api/threads";
import type { AgentInfo, EnvironmentInfo } from "../contract";
import { usePolling } from "../hooks/usePolling";
import { whyUnavailable } from "../utils/agents";
import { MoreAgentsHint } from "./MoreAgentsHint";

/** The machines whose agents Porta can use. */
export function MachinesSettings() {
  const { data } = usePolling(agentsApi.environments, 5_000);
  return (
    <div className="settings-section">
      <h2 className="settings-section-title">Machines</h2>
      {data?.environments.map((environment) => (
        <Machine key={environment.id} environment={environment} />
      ))}
    </div>
  );
}

function Machine({ environment }: { environment: EnvironmentInfo }) {
  const problemOf = ({ adapterId }: AgentInfo) =>
    whyUnavailable([environment], { environmentId: environment.id, adapterId });
  return (
    <div className="settings-row">
      <div className="settings-row-info">
        <span className="settings-row-label">{environment.name}</span>
        {environment.agents.map((agent) => (
          <span key={agent.adapterId} className="settings-row-desc">
            {agent.name}
            {agent.version && ` ${agent.version}`}:{" "}
            {problemOf(agent) ?? "Ready"}
          </span>
        ))}
        <MoreAgentsHint environments={[environment]} />
      </div>
    </div>
  );
}
