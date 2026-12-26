import type { AgentRef, EnvironmentInfo } from "../contract";
import {
  agentKey,
  agentLabel,
  findAgent,
  whyUnavailable,
} from "../utils/agents";

interface Props {
  environments: EnvironmentInfo[];
  value?: AgentRef;
  onChange: (agent: AgentRef) => void;
}

/** Chooses an agent, and its machine where more than one has agents. */
export function AgentSelect({ environments, value, onChange }: Props) {
  const optionsOf = ({ id: environmentId, agents }: EnvironmentInfo) =>
    agents.map(({ adapterId }) => {
      const ref = { environmentId, adapterId };
      const name = agentLabel(environments, ref);
      const unavailable = whyUnavailable(findAgent(environments, ref)!);
      return (
        <option
          key={adapterId}
          value={agentKey(ref)}
          disabled={!!unavailable}
          title={unavailable}
        >
          {unavailable ? `${name} (unavailable)` : name}
        </option>
      );
    });

  return (
    <select
      className="settings-select"
      aria-label="Agent"
      value={value ? agentKey(value) : ""}
      onChange={({ target }) => {
        const [environmentId, adapterId] = target.value.split("/");
        onChange({ environmentId, adapterId });
      }}
    >
      {!value && <option value="">Choose an agent</option>}
      {environments.length === 1
        ? optionsOf(environments[0])
        : environments.map((environment) => (
            <optgroup key={environment.id} label={environment.name}>
              {optionsOf(environment)}
            </optgroup>
          ))}
    </select>
  );
}
