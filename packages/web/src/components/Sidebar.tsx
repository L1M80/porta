import { useMemo, useState, useRef, useEffect, useCallback } from "react";
import type { NativeSession } from "../contract";
import type { SearchResult } from "../hooks/useSearch";
import {
  groupByProject,
  type SidebarEntry,
} from "../transforms/sidebarEntries";
import {
  IconPlus,
  IconSearch,
  IconMenu,
  IconMore,
  IconSpinner,
  IconGear,
} from "./Icons";
import { SearchModal } from "./SearchModal";

interface Props {
  entries: SidebarEntry[];
  /** ID of the open conversation or thread. */
  activeId: string | null;
  onOpen: (entry: SidebarEntry | SearchResult["target"]) => void;
  onNew: () => void;
  onDelete: (entry: SidebarEntry) => void;
  onSettings: () => void;
  /** Names the agent a session belongs to. */
  nameOf: (session: NativeSession) => string;
  /** Why there are no threads, if something is wrong with them. */
  problem?: string;
  /** What the entries leave out, in sentences. */
  missing: string[];
  loading: boolean;
  /** Why the conversations could not be loaded. */
  error: string | null;
  connected: boolean;
  isOpen: boolean;
  onToggle: () => void;
}

const PREVIEW_COUNT = 3;

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/** Three-dot context menu */
function ContextMenu({
  onDelete,
  onClose,
}: {
  onDelete: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  return (
    <div ref={ref} className="context-menu">
      <button
        className="context-menu-item danger"
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
          onClose();
        }}
      >
        Delete
      </button>
    </div>
  );
}

// ── Sidebar action items ──

interface SidebarAction {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
}

export function Sidebar({
  entries,
  activeId,
  onOpen,
  onNew,
  onDelete,
  onSettings,
  nameOf,
  problem,
  missing,
  loading,
  error,
  connected,
  isOpen,
  onToggle,
}: Props) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);

  const closeMenu = useCallback(() => setMenuOpen(null), []);
  const closeSearch = useCallback(() => setSearchOpen(false), []);

  const groups = useMemo(() => groupByProject(entries), [entries]);

  const toggleGroup = (name: string) => {
    setCollapsed((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const toggleExpanded = (name: string) => {
    setExpanded((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const actions: SidebarAction[] = [
    { icon: <IconPlus size={14} />, label: "New Chat", onClick: onNew },
    {
      icon: <IconSearch size={14} />,
      label: "Search",
      onClick: () => setSearchOpen(true),
    },
    { icon: <IconGear size={14} />, label: "Settings", onClick: onSettings },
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
    const lastSeen = seenAt[id];
    // Show update dot only if the thread was *previously opened* and
    // has been modified since we last saw it.
    // No seenAt record = never opened → no "update" concept → no dot.
    const hasUpdates =
      status === "idle" &&
      id !== activeId &&
      !!lastSeen &&
      new Date(entry.updatedAt).getTime() > new Date(lastSeen).getTime();

    return (
      <div
        key={key}
        className={`sidebar-item ${id === activeId ? "active" : ""} ${entry.dimmed ? "dimmed" : ""}`}
        onClick={() => onOpen(entry)}
      >
        <div className="sidebar-item-content">
          <div className="sidebar-item-title">{entry.title}</div>
          <div
            className={`sidebar-item-meta ${status === "waiting" ? "waiting" : ""}`}
          >
            {[
              status === "waiting"
                ? "Needs your answer"
                : entry.updatedAt && relativeTime(entry.updatedAt),
              entry.detail,
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
        <div className="sidebar-item-right">
          {status === "running" && (
            <IconSpinner size={13} className="item-indicator" />
          )}
          {status === "waiting" && <span className="item-dot waiting" />}
          {hasUpdates && <span className="item-dot" />}
          {/* Sessions belong to their agent. Porta does not delete them. */}
          {entry.kind !== "session" && !entry.damaged && (
            <button
              className="sidebar-item-menu-btn"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen(menuOpen === key ? null : key);
              }}
              title="More options"
            >
              <IconMore size={13} />
            </button>
          )}
          {menuOpen === key && (
            <ContextMenu onDelete={() => onDelete(entry)} onClose={closeMenu} />
          )}
        </div>
      </div>
    );
  };

  // ── Collapsed state: icon strip ──
  if (!isOpen) {
    return (
      <aside className="sidebar sidebar-collapsed">
        <div className="sidebar-collapsed-icons">
          <button
            className="sidebar-icon-btn"
            onClick={onToggle}
            title="Expand sidebar"
          >
            <IconMenu size={16} />
          </button>
          {actions.map((action, i) => (
            <button
              key={i}
              className={`sidebar-icon-btn ${action.active ? "active" : ""}`}
              onClick={action.onClick}
              title={action.label}
            >
              {action.icon}
            </button>
          ))}
        </div>
        <div
          className="sidebar-collapsed-bottom"
          title={connected ? "Connected" : "Disconnected"}
        />
      </aside>
    );
  }

  // ── Open state ──
  return (
    <aside className="sidebar">
      {/* Header: brand + collapse */}
      <div className="sidebar-header">
        <span
          className="sidebar-brand"
          title={connected ? "Connected" : "Disconnected"}
        >
          Porta
        </span>
        <button
          className="sidebar-icon-btn"
          onClick={onToggle}
          title="Collapse sidebar"
        >
          <IconMenu size={16} />
        </button>
      </div>

      {/* Action buttons */}
      <div className="sidebar-actions">
        {actions.map((action, i) => (
          <button
            key={i}
            className={`sidebar-action-btn ${action.active ? "active" : ""}`}
            onClick={action.onClick}
          >
            <span className="sidebar-action-icon">{action.icon}</span>
            <span className="sidebar-action-label">{action.label}</span>
          </button>
        ))}
      </div>

      {/* Conversation list */}
      <div className="sidebar-list">
        {problem && (
          <div className="list-note" role="alert">
            {problem}
          </div>
        )}
        {loading && entries.length === 0 ? (
          <div
            style={{ display: "flex", justifyContent: "center", padding: 20 }}
          >
            <div className="loading-spinner" />
          </div>
        ) : error && entries.length === 0 ? (
          <p className="sidebar-empty" role="alert">
            {error}
          </p>
        ) : (
          groups.map((group) => {
            const totalCount = group.entries.length;
            const isGroupCollapsed = collapsed[group.name] ?? false;
            const isExpanded = expanded[group.name] ?? false;
            const visibleItems = isExpanded
              ? group.entries
              : group.entries.slice(0, PREVIEW_COUNT);
            const hiddenCount = totalCount - PREVIEW_COUNT;

            return (
              <div key={group.name} className="workspace-group">
                <button
                  className="workspace-group-header"
                  onClick={() => toggleGroup(group.name)}
                >
                  <span
                    className={`workspace-group-chevron ${isGroupCollapsed ? "collapsed" : ""}`}
                  >
                    ▾
                  </span>
                  <span className="workspace-group-name">{group.name}</span>
                  <span className="workspace-group-count">{totalCount}</span>
                </button>

                {!isGroupCollapsed && (
                  <div className="workspace-group-items">
                    {visibleItems.map(renderItem)}

                    {hiddenCount > 0 && (
                      <button
                        className="see-all-btn"
                        onClick={() => toggleExpanded(group.name)}
                      >
                        {isExpanded ? "Show less" : `Show all (${totalCount})`}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
        {missing.length > 0 && (
          <div className="list-note">{missing.join(" ")}</div>
        )}
      </div>

      {searchOpen && (
        <SearchModal nameOf={nameOf} onOpen={onOpen} onClose={closeSearch} />
      )}
    </aside>
  );
}
