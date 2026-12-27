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
  return (
    <div className="chat-area">
      <div
        className="page-state"
        role={kind === "problem" ? "alert" : undefined}
      >
        {kind === "loading" && <Spinner />}
        {kind === "empty" && <IconMessageCircle size={40} />}
        {kind === "problem" && <IconAlertTriangle size={40} />}
        {text && <p>{text}</p>}
        {children}
      </div>
    </div>
  );
}
