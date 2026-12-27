import type { AgentRef, EnvironmentInfo } from "../contract";
import {
  agentKey,
  agentLabel,
  findAgent,
  whyUnavailable,
} from "../utils/agents";
import { AgentDot } from "./ui/AgentName";
import { Select } from "./ui/Select";

interface Props {
  environments: EnvironmentInfo[];
  value?: AgentRef;
  onChange: (agent: AgentRef) => void;
}

/** Chooses an agent, and its machine where more than one has agents. */
export function AgentSelect({ environments, value, onChange }: Props) {
  const options = environments.flatMap(({ id: environmentId, name, agents }) =>
    agents.map(({ adapterId }) => {
      const ref = { environmentId, adapterId };
      const label = agentLabel(environments, ref);
      const unavailable = whyUnavailable(environments, ref);
      return {
        value: agentKey(ref),
        label: unavailable ? `${label} (unavailable)` : label,
        disabled: !!unavailable,
        title: unavailable,
        group: environments.length > 1 ? name : undefined,
      };
    }),
  );
  return (
    <Select
      label="Agent"
      icon={
        <AgentDot
          adapterId={
            value && findAgent(environments, value)?.agent.adapterId
          }
        />
      }
      options={options}
      value={value ? agentKey(value) : ""}
      placeholder="Choose an agent"
      onChange={(key) => {
        const [environmentId, adapterId] = key.split("/");
        onChange({ environmentId, adapterId });
      }}
    />
  );
}
