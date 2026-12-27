import { useEffect, useMemo, useState } from "react";
import {
  groupByProject,
  NO_PROJECT,
  type SidebarEntry,
} from "../transforms/sidebarEntries";
import { EntryText } from "./EntryText";
import { IconGear, IconMenu, IconPlus, IconSearch, IconSpinner } from "./Icons";
import { Spinner } from "./ui/Busy";
import { Chevron } from "./ui/Chevron";
import { IconButton } from "./ui/IconButton";
import { Menu } from "./ui/Menu";
import { Problem } from "./ui/Problem";

interface Props {
  entries: SidebarEntry[];
  /** ID of the open conversation or thread. */
  activeId: string | null;
  onOpen: (entry: SidebarEntry) => void;
  onNew: () => void;
  onSearch: () => void;
  onDelete: (entry: SidebarEntry) => void;
  onSettings: () => void;
  /** Why the entries are missing or out of date, or nobody can be asked. */
  problem?: string;
  /** What the entries leave out, in sentences. */
  missing: string[];
  loading: boolean;
  isOpen: boolean;
  onToggle: () => void;
}

const PREVIEW_COUNT = 3;

/** Turns one key on or off. */
const toggle = (key: string) => (on: Record<string, boolean>) => ({
  ...on,
  [key]: !on[key],
});

export function Sidebar({
  entries,
  activeId,
  onOpen,
  onNew,
  onSearch,
  onDelete,
  onSettings,
  problem,
  missing,
  loading,
  isOpen,
  onToggle,
}: Props) {
  /** Projects whose entries are hidden, and those that show all of them. */
  const [shut, setShut] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const groups = useMemo(() => groupByProject(entries), [entries]);

  const actions = [
    { Icon: IconPlus, label: "New Chat", onClick: onNew },
    { Icon: IconSearch, label: "Search", onClick: onSearch },
    { Icon: IconGear, label: "Settings", onClick: onSettings },
  ];

  // Track when each entry was last "seen" by the user.
  // Stored as { id: updatedAt-at-moment-of-opening }.
  const [seenAt, setSeenAt] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem("porta:seenAt") ?? "{}");
    } catch {
      return {};
    }
  });

  // What is open counts as seen, also when it receives updates.
  const active = entries.find(({ id }) => id === activeId);
  if (active && seenAt[active.id] !== active.updatedAt) {
    setSeenAt({ ...seenAt, [active.id]: active.updatedAt });
  }
  useEffect(() => {
    try {
      localStorage.setItem("porta:seenAt", JSON.stringify(seenAt));
    } catch {
      // localStorage can be unavailable in restricted browser contexts.
    }
  }, [seenAt]);

  const renderItem = (entry: SidebarEntry) => {
    const { key, id, status } = entry;
    const isActive = id === activeId;
    const lastSeen = seenAt[id];
    // Show update dot only if the thread was *previously opened* and
    // has been modified since we last saw it.
    // No seenAt record = never opened → no "update" concept → no dot.
    const hasUpdates =
      status === "idle" &&
      !isActive &&
      !!lastSeen &&
      new Date(entry.updatedAt).getTime() > new Date(lastSeen).getTime();

    return (
      <div
        key={key}
        className={`sidebar-row ${isActive ? "active" : ""} ${entry.dimmed ? "dimmed" : ""}`}
      >
        <button
          type="button"
          className="sidebar-item"
          aria-current={isActive ? "page" : undefined}
          onClick={() => onOpen(entry)}
        >
          <span className="sidebar-item-text">
            <EntryText entry={entry} />
          </span>
          <span className="sidebar-item-sign">
            {status === "running" && <IconSpinner size={13} />}
            {status === "waiting" && <span className="item-dot waiting" />}
            {hasUpdates && (
              <span className="item-dot" role="img" aria-label="New" />
            )}
          </span>
        </button>
        {/* Sessions belong to their agent. Porta does not delete them. */}
        {entry.kind !== "session" && !entry.damaged && (
          <Menu
            className="sidebar-item-menu-btn"
            label="More options"
            items={[
              { label: "Delete", danger: true, onClick: () => onDelete(entry) },
            ]}
          />
        )}
      </div>
    );
  };

  // ── Collapsed state: icon strip ──
  if (!isOpen) {
    return (
      <aside className="sidebar sidebar-collapsed">
        <IconButton
          icon={<IconMenu size={16} />}
          label="Expand sidebar"
          onClick={onToggle}
        />
        {actions.map(({ Icon, label, onClick }) => (
          <IconButton
            key={label}
            icon={<Icon size={14} />}
            label={label}
            onClick={onClick}
          />
        ))}
      </aside>
    );
  }

  // ── Open state ──
  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <span className="sidebar-brand">Porta</span>
        <IconButton
          icon={<IconMenu size={16} />}
          label="Collapse sidebar"
          onClick={onToggle}
        />
      </div>
      {problem && <Problem>{problem}</Problem>}

      <div className="sidebar-actions">
        {actions.map(({ Icon, label, onClick }) => (
          <button
            key={label}
            type="button"
            className="sidebar-action-btn"
            onClick={onClick}
          >
            <Icon size={14} />
            {label}
          </button>
        ))}
      </div>

      <div className="sidebar-list">
        {loading && entries.length === 0 && (
          <div className="list-state">
            <Spinner />
          </div>
        )}
        {groups.map(({ project, entries: all }) => {
          const name = project ?? "";
          const isExpanded = expanded[name];
          return (
            <div key={name} className="workspace-group">
              <button
                type="button"
                className="workspace-group-header"
                aria-expanded={!shut[name]}
                onClick={() => setShut(toggle(name))}
              >
                <span className="workspace-group-name one-line">
                  {project ?? NO_PROJECT}
                </span>
                <span className="workspace-group-count">{all.length}</span>
                <Chevron />
              </button>
              {!shut[name] && (
                <div className="workspace-group-items">
                  {(isExpanded ? all : all.slice(0, PREVIEW_COUNT)).map(
                    renderItem,
                  )}
                  {all.length > PREVIEW_COUNT && (
                    <button
                      type="button"
                      className="see-all-btn"
                      onClick={() => setExpanded(toggle(name))}
                    >
                      {isExpanded ? "Show less" : `Show all (${all.length})`}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {missing.length > 0 && (
          <div className="list-note">{missing.join(" ")}</div>
        )}
      </div>
    </aside>
  );
}
