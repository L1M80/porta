import type { ReactNode } from "react";

/** The color of an agent. */
export const AgentDot = ({ adapterId }: { adapterId?: string }) => (
  <span className="agent-dot" data-agent={adapterId} aria-hidden="true" />
);

interface Props {
  name: string;
  adapterId?: string;
  /** What the agent does right now, for example "Thinking…". */
  state?: ReactNode;
}

/** The name of an agent, in its color. */
export const AgentName = ({ name, adapterId, state }: Props) => (
  <span className="agent-name" data-agent={adapterId}>
    <AgentDot adapterId={adapterId} />
    <strong>{name}</strong>
    {state && <span className="agent-state">{state}</span>}
  </span>
);
