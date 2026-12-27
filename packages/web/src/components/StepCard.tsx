import { useState, type ReactNode } from "react";
import type { StepWord } from "../transforms/stepWord";
import type { IconTerminal } from "./Icons";
import { Chevron } from "./ui/Chevron";
import { CopyButton } from "./ui/CopyButton";

interface LineProps {
  icon: typeof IconTerminal;
  word?: StepWord;
  /** What the step is. */
  children: ReactNode;
}

/** A step in one line. */
export const StepLine = ({ icon: Icon, word, children }: LineProps) => (
  <>
    <span className="step-icon">
      <Icon size={13} />
    </span>
    <span className="step-text">{children}</span>{" "}
    {word && (
      <span className={`step-word ${word.tone ?? ""}`}>{word.text}</span>
    )}
  </>
);

interface Props extends LineProps {
  /** What the button copies. */
  copy?: string;
  /** What there is to see when the card is open. */
  details?: ReactNode;
  /** The card opens by itself, but only once. */
  opens?: boolean;
}

/** The frame of every step: one line, and more below it on request. */
export function StepCard({ copy, details, opens, ...line }: Props) {
  /** Undefined until the reader, or a turn that is under way, has decided. */
  const [isOpen, setOpen] = useState<boolean>();
  if (opens && isOpen === undefined) setOpen(true);

  return (
    <div className={`chat-block step-card ${line.word?.tone ?? ""}`}>
      <div className="step-row">
        {details ? (
          <button
            type="button"
            className="step-line"
            aria-expanded={!!isOpen}
            onClick={() => setOpen(!isOpen)}
          >
            <StepLine {...line} />
          </button>
        ) : (
          <div className="step-line">
            <StepLine {...line} />
          </div>
        )}
        {copy && <CopyButton text={copy} />}
        {details && <Chevron />}
      </div>
      {isOpen && details && <div className="step-details">{details}</div>}
    </div>
  );
}
