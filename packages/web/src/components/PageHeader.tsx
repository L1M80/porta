import type { ReactNode } from "react";
import { IconFolder, IconMenu } from "./Icons";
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
  /** Who takes part. Leave it out where there is only Antigravity anyway. */
  agents?: HeaderAgent[];
  project?: string;
  onMenuToggle: () => void;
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
      <div className="main-header-text">
        <h1 className="main-header-title" onClick={scrollUp}>
          {title}
        </h1>
        {agents.length > 0 && (
          <div className="main-header-agents">
            {agents.map(({ id, ...agent }) => (
              <AgentName key={id} {...agent} />
            ))}
          </div>
        )}
      </div>
      <div className="main-header-actions">
        {children}
        {project && (
          <span className="main-header-project">
            <IconFolder size={11} /> {project}
          </span>
        )}
      </div>
    </header>
  );
}
