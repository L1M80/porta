import type { AccessLevel, AgentInfo } from "../contract";

interface Props {
  /** Undefined while Porta does not know it. */
  agent: AgentInfo | undefined;
  value: AccessLevel;
  onChange: (access: AccessLevel) => void;
}

/** What an agent may do on its own. Porta offers nothing above "edit". */
export function AccessSelect({ agent, value, onChange }: Props) {
  if (agent && !agent.capabilities.accessLevels) {
    return (
      <p className="thread-hint">
        The settings of {agent.name} decide when it asks you.
      </p>
    );
  }
  return (
    <select
      className="settings-select"
      aria-label="Access"
      value={value}
      onChange={({ target }) => onChange(target.value as AccessLevel)}
    >
      <option value="ask">Ask before changing anything</option>
      <option value="edit">Edit project files without asking</option>
    </select>
  );
}
