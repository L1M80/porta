import type { ReactNode } from "react";
import { IconChevronLeft, IconFolder, IconMenu } from "./Icons";
import { AgentName } from "./ui/AgentName";
import { IconButton } from "./ui/IconButton";

export interface HeaderAgent {
  id: string;
  name: string;
  adapterId?: string;
  /** What it does right now. */
  state?: string;
}

interface Props {
  title: string;
  /** Who takes part. */
  agents?: HeaderAgent[];
  project?: string;
  onMenuToggle: () => void;
  /** Present on a page that belongs to another one. */
  onBack?: () => void;
  /** Buttons for what the header names. */
  children?: ReactNode;
}

const scrollUp = () =>
  document
    .querySelector(".chat-area")
    ?.scrollTo({ top: 0, behavior: "smooth" });

/** The top of every page: what is open, who takes part, and what they do. */
export function PageHeader({
  title,
  agents = [],
  project,
  onMenuToggle,
  onBack,
  children,
}: Props) {
  return (
    <header className="main-header">
      <IconButton
        className="mobile-menu-btn"
        icon={<IconMenu size={18} />}
        label="Open menu"
        onClick={onMenuToggle}
      />
      {onBack && (
        <IconButton
          icon={<IconChevronLeft size={18} />}
          label="Back to chat"
          onClick={onBack}
        />
      )}
      <div className="main-header-text">
        <h1 className="main-header-title one-line" onClick={scrollUp}>
          {title}
        </h1>
        {(agents.length > 0 || project) && (
          <div className="main-header-line">
            {agents.map(({ id, ...agent }) => (
              <AgentName key={id} {...agent} />
            ))}
            {project && (
              <span className="main-header-project">
                <IconFolder size={11} />
                {project}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="main-header-actions">{children}</div>
    </header>
  );
}
