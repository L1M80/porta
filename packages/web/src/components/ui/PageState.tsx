import type { ReactNode } from "react";
import { IconAlertTriangle, IconMessageCircle } from "../Icons";
import { Spinner } from "./Busy";

interface Props {
  kind: "loading" | "empty" | "problem";
  text?: string;
  /** What can be done about it. */
  children?: ReactNode;
}

/** Stands in place of a chat that is not here, or has nothing to show. */
export function PageState({ kind, text, children }: Props) {
  const isProblem = kind === "problem";
  const Icon = isProblem ? IconAlertTriangle : IconMessageCircle;
  return (
    <div className="chat-area">
      <div className="chat-empty" role={isProblem ? "alert" : undefined}>
        {kind === "loading" ? (
          <Spinner />
        ) : (
          <div className="chat-empty-icon">
            <Icon size={48} />
          </div>
        )}
        {text && (
          <div className={`chat-empty-text ${isProblem ? "page-state" : ""}`}>
            {text}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
