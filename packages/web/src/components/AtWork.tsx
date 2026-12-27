import type { ReactNode } from "react";
import { needsDots } from "../transforms/agentState";
import { MessageHeader } from "./Message";
import { TypingDots } from "./ui/Busy";

interface Props {
  name: string;
  adapterId?: string;
  /** What the agent does right now. */
  state: string;
  /** What else belongs next to the name. */
  notes?: ReactNode;
  /** What the agent has done so far. */
  children?: ReactNode;
}

/** An agent at work. It stands below everything that was said. */
export const AtWork = ({ state, notes, children, ...agent }: Props) => (
  <section className="message assistant" aria-label={`${agent.name}: ${state}`}>
    <MessageHeader {...agent} state={state}>
      {notes}
    </MessageHeader>
    {children}
    {needsDots(state) && <TypingDots />}
  </section>
);
