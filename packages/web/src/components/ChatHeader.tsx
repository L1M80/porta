import type { ReactNode } from "react";
import { IconMenu, IconFolder } from "./Icons";

interface Props {
  title: string;
  projectName?: string;
  onMenuToggle?: () => void;
  /** Buttons for what the header names. */
  children?: ReactNode;
}

export function ChatHeader({
  title,
  projectName,
  onMenuToggle,
  children,
}: Props) {
  return (
    <div className="main-header">
      {onMenuToggle && (
        <button
          className="mobile-menu-btn"
          onClick={onMenuToggle}
          title="Open menu"
        >
          <IconMenu size={18} />
        </button>
      )}
      <span
        className="main-header-title"
        onClick={() => {
          document
            .querySelector(".chat-area")
            ?.scrollTo({ top: 0, behavior: "smooth" });
        }}
      >
        {title}
      </span>
      <div className="main-header-actions">
        {children}
        {projectName && (
          <span className="main-header-project">
            <IconFolder size={11} /> {projectName}
          </span>
        )}
      </div>
    </div>
  );
}
