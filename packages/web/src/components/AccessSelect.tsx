import type { AccessLevel, AgentInfo } from "../contract";
import { IconLock } from "./Icons";
import { Select } from "./ui/Select";

interface Props {
  /** Undefined while Porta does not know it. */
  agent: AgentInfo | undefined;
  value: AccessLevel;
  onChange: (access: AccessLevel) => void;
}

const LEVELS: { value: AccessLevel; label: string }[] = [
  { value: "ask", label: "Ask before changing anything" },
  { value: "edit", label: "Edit project files without asking" },
];

/** What an agent may do on its own. Porta offers nothing above "edit". */
export function AccessSelect({ agent, value, onChange }: Props) {
  const isFixed = agent?.capabilities.accessLevels === false;
  return (
    <Select
      label="Access"
      icon={<IconLock size={13} />}
      options={isFixed ? [] : LEVELS}
      value={value}
      placeholder={agent && `As set in ${agent.name}`}
      disabled={isFixed}
      title={
        isFixed
          ? `The settings of ${agent.name} decide when it asks you.`
          : undefined
      }
      onChange={(level) => onChange(level as AccessLevel)}
    />
  );
}
