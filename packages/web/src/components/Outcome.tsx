import type { ReactNode } from "react";
import { IconAlertTriangle } from "./Icons";

interface Props {
  /** Something went wrong. */
  hasFailed?: boolean;
  /** What happened. */
  text?: string;
  /** What else there is to say about it. */
  children?: ReactNode;
  /** What can be done about it. */
  actions?: ReactNode;
  /** "alert" when the reader has to know it at once. */
  role?: "alert";
}

/** Says how something ended when it did not simply end with an answer. */
export const Outcome = ({
  hasFailed,
  text,
  children,
  actions,
  role,
}: Props) => (
  <div className="outcome" role={role}>
    {text && (
      <div className={`outcome-text ${hasFailed ? "failed" : ""}`}>
        {hasFailed && <IconAlertTriangle size={13} />}
        <span>{text}</span>
      </div>
    )}
    {children}
    {actions && <div className="outcome-actions">{actions}</div>}
  </div>
);
