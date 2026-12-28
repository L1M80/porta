import { useState, type ReactNode } from "react";
import type { CommandItem } from "../contract";
import { endOfCommand } from "../transforms/stepEnd";
import { IconTerminal } from "./Icons";
import { StepCard, StepToggle } from "./StepCard";
import { CopyButton } from "./ui/CopyButton";

interface Props extends Pick<
  CommandItem,
  "command" | "cwd" | "output" | "exitCode" | "status"
> {
  /** What the agent asks about it. */
  children?: ReactNode;
}

/** A command, with its output on request. */
export function CommandCard({ children, ...item }: Props) {
  const { command, cwd, output } = item;
  const [isOpen, setOpen] = useState(false);
  const { color = "", ...end } = endOfCommand(item);
  return (
    <StepCard className={`command-card ${color}`}>
      <StepToggle
        icon={IconTerminal}
        end={end}
        opens={output && "output"}
        isOpen={isOpen}
        onToggle={setOpen}
      >
        <code className="step-card-command">{command}</code>
      </StepToggle>
      {cwd && <div className="step-card-cwd">{cwd}</div>}
      {children}
      {isOpen && output && <pre className="step-card-output">{output}</pre>}
      <CopyButton
        className="msg-action-btn step-copy-btn"
        size={12}
        text={output ? `$ ${command}\n${output}` : `$ ${command}`}
      />
    </StepCard>
  );
}
