import { useState } from "react";
import type { Thoughts } from "../types";
import { IconChevron, IconList } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";
import { CopyButton } from "./ui/CopyButton";

interface Props {
  thoughts: Thoughts;
  /** Name of the agent's machine, unless it is the one of the server. */
  machine?: string;
  /** The agent follows this plan right now. */
  isLive?: boolean;
}

/** What an agent thinks before it goes on. It opens by itself while it is new. */
export function PlanBlock({ thoughts, machine, isLive = false }: Props) {
  const { text, duration = "", isPlan } = thoughts;
  const [isOpen, setOpen] = useState(isLive);
  const [, seconds] = /([\d.]+)s/.exec(duration) ?? [];
  const label = isPlan ? "Implementation plan" : "Thoughts";
  return (
    <details
      className={`implementation-plan-block ${isLive ? "live" : ""}`}
      open={isOpen}
      onToggle={({ currentTarget }) => setOpen(currentTarget.open)}
    >
      <summary className="implementation-plan-header">
        <span className="implementation-plan-icon">
          <IconList size={13} />
        </span>
        <span className="implementation-plan-label">
          {isLive ? `Live ${label.toLowerCase()}` : label}
        </span>
        {isLive && <span className="implementation-plan-live-badge">Live</span>}
        {seconds && (
          <span className="implementation-plan-meta">
            {Number(seconds).toFixed(1)}s
          </span>
        )}
        <span className="implementation-plan-action">
          {isOpen ? "Hide" : "View"}
        </span>
        <span className="implementation-plan-chevron">
          <IconChevron size={13} />
        </span>
      </summary>
      <div className="implementation-plan-content">
        <MarkdownContent text={text} machine={machine} />
        <div className="implementation-plan-actions">
          <CopyButton
            className="msg-action-btn implementation-plan-copy"
            label={`Copy ${label.toLowerCase()}`}
            text={text}
          />
        </div>
      </div>
    </details>
  );
}
