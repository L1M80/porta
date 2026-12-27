import type { Participant } from "../../contract";
import { AgentDot } from "../ui/AgentName";

interface Props {
  agents: Participant[];
  /** IDs of the agents that will answer. */
  value: string[];
  onChange: (ids: string[]) => void;
  /** Agents join in by themselves. */
  isOpen?: boolean;
}

/** Shows who answers the next message. A single agent leaves no choice. */
export function Recipients({ agents, value, onChange, isOpen }: Props) {
  if (agents.length < 2) return null;
  const toggle = (id: string) =>
    onChange(
      value.includes(id)
        ? value.filter((other) => other !== id)
        : [...value, id],
    );
  return (
    <div className="recipients" role="group" aria-label="Who answers">
      {agents.map(({ id, name, agent }) => (
        <button
          key={id}
          type="button"
          className="chip"
          data-agent={agent?.adapterId}
          aria-pressed={value.includes(id)}
          onClick={() => toggle(id)}
        >
          <AgentDot adapterId={agent?.adapterId} />
          {name}
        </button>
      ))}
      {value.length === 0 && (
        <span className="hint">
          {isOpen ? "Any agent can answer." : "Nobody will answer."}
        </span>
      )}
    </div>
  );
}
