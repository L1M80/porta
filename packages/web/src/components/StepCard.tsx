/** The frame of everything that stands between the messages. */

import type { ComponentProps, ReactNode } from "react";
import type { StepEnd } from "../transforms/stepEnd";
import type { IconTerminal } from "./Icons";

/** Shows whether what is below it is open. */
export const Chevron = ({ isOpen }: { isOpen: boolean }) => (
  <span
    className={`step-card-chevron ${isOpen ? "open" : ""}`}
    aria-hidden="true"
  >
    ▾
  </span>
);

/** `className` says which card it is, and how the step has ended. */
export const StepCard = ({ className, ...rest }: ComponentProps<"div">) => (
  <div className="message system">
    <div className={`chat-block step-card ${className}`} {...rest} />
  </div>
);

interface LineProps {
  icon?: typeof IconTerminal;
  /** Shown in a word at the end of the line. */
  end?: StepEnd;
  /** What the step is. */
  children: ReactNode;
}

const LineContent = ({ icon: Icon, end, children }: LineProps) => (
  <>
    {Icon && (
      <span className="step-card-icon">
        <Icon size={12} />
      </span>
    )}
    {children}
    {end?.word && <span className="subagent-status">{end.word}</span>}
  </>
);

/** The first line of a card. */
export const StepLine = (props: LineProps) => (
  <div className="step-card-header">
    <LineContent {...props} />
  </div>
);

interface ToggleProps extends LineProps {
  /** What the line opens, for example "output". Empty if there is nothing. */
  opens?: string;
  isOpen: boolean;
  onToggle: (isOpen: boolean) => void;
}

/** The first line of a card that can have more to see. */
export const StepToggle = ({
  opens,
  isOpen,
  onToggle,
  ...line
}: ToggleProps) => (
  <button
    type="button"
    className="step-card-header"
    title={opens && `Toggle ${opens}`}
    aria-expanded={opens ? isOpen : undefined}
    onClick={() => opens && onToggle(!isOpen)}
  >
    <LineContent {...line} />
    {opens && <Chevron isOpen={isOpen} />}
  </button>
);

interface InfoProps {
  icon?: typeof IconTerminal;
  hasFailed?: boolean;
  /** What can be done about it. */
  actions?: ReactNode;
  /** "alert" when the reader has to know it at once. */
  role?: "alert";
  children: ReactNode;
}

/** Says something in a line, for example what an agent has read. */
export const InfoCard = ({
  icon,
  hasFailed,
  actions,
  role,
  children,
}: InfoProps) => (
  <StepCard className={`info-card ${hasFailed ? "failed" : ""}`} role={role}>
    <StepLine icon={icon}>
      <span className="info-card-text">{children}</span>
    </StepLine>
    {actions && <div className="info-card-actions">{actions}</div>}
  </StepCard>
);
