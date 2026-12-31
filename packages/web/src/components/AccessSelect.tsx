import { useState } from "react";
import type { AccessLevel, AgentInfo } from "../contract";
import { accessChoices, accessFor } from "../utils/agents";
import { IconLock } from "./Icons";
import { ConfirmDialog } from "./ui/Dialog";
import { Select } from "./ui/Select";

interface Props {
  /** Undefined while Porta does not know it. */
  agent: AgentInfo | undefined;
  /** Missing while the human has not chosen. */
  value?: AccessLevel;
  disabled?: boolean;
  onChange: (access: AccessLevel) => void;
}

/** What an agent may do on its own. */
export function AccessSelect({ agent, value, disabled, onChange }: Props) {
  const [asking, setAsking] = useState(false);
  const levels = accessChoices(agent);
  const isFixed = agent && levels.length === 0;
  return (
    <>
      <Select
        label="Access"
        icon={<IconLock size={12} />}
        options={levels.map(({ level, name, description }) => ({
          value: level,
          label: name,
          note: description,
        }))}
        value={accessFor(agent, value)}
        placeholder={isFixed ? `As set in ${agent.name}` : "Access"}
        disabled={disabled || isFixed}
        title={
          isFixed
            ? `The settings of ${agent.name} decide when it asks you.`
            : "Select permissions"
        }
        onChange={(level) => {
          if (level === "full") setAsking(true);
          else onChange(level as AccessLevel);
        }}
      />
      {/* Codex asks the same. */}
      {asking && (
        <ConfirmDialog
          question="Turn on Full Access?"
          action="Confirm"
          onConfirm={async () => onChange("full")}
          onClose={() => setAsking(false)}
        >
          {agent?.name} will be able to run commands, use the internet, and
          create and edit files anywhere on its computer without your
          permission.
        </ConfirmDialog>
      )}
    </>
  );
}
