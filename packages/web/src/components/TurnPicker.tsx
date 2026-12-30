import type { ReactNode } from "react";
import { AgentDot } from "./ui/AgentName";
import { Select, type SelectOption } from "./ui/Select";

interface Props {
  /** The turns to choose from, the newest first. */
  turns: SelectOption[];
  /** The open one. */
  value: string;
  onChange: (turn: string) => void;
  /** Whose turn it is. */
  adapterId?: string;
  /** What there is to know about it, each in a word or two. */
  notes: (string | false | undefined)[];
  /** What it was about. */
  children?: ReactNode;
}

/** The top of the activity: whose turn it is, and a list of the others. */
export const TurnPicker = ({
  turns,
  value,
  onChange,
  adapterId,
  notes,
  children,
}: Props) => (
  <div className="turn-picker">
    <Select
      label="Turn"
      icon={<AgentDot adapterId={adapterId} />}
      options={turns}
      value={value}
      onChange={onChange}
    />
    <p className="hint">{notes.filter(Boolean).join(" · ")}</p>
    {children}
  </div>
);
