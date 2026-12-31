import { useEffect, useMemo, useState } from "react";
import type { FolderProject } from "../contract";
import {
  describeEntry,
  groupByProject,
  NO_PROJECT,
  type SidebarEntry,
} from "../transforms/sidebarEntries";
import {
  IconFolder,
  IconGear,
  IconMenu,
  IconPlus,
  IconSearch,
  IconSpinner,
} from "./Icons";
import { Spinner } from "./ui/Busy";
import { IconButton } from "./ui/IconButton";
import { Menu } from "./ui/Menu";

interface Props {
  entries: SidebarEntry[];
  projects?: {
    folders: FolderProject[];
    add: () => void;
    open: (folder: FolderProject) => void;
    remove: (folder: FolderProject) => void;
  };
  /** ID of the open conversation or thread. */
  activeId: string | null;
  onOpen: (entry: SidebarEntry) => void;
  onNew: () => void;
  onSearch: () => void;
  onDelete: (entry: SidebarEntry) => void;
  onSettings: () => void;
  /** Why there are no entries. */
  problem?: string;
  /** What else there is to know about the list, in sentences. */
  notes: (string | undefined)[];
  /** Whether it matters who takes part. */
  showsAgents: boolean;
  /** Antigravity runs. */
  connected: boolean;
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
  projects,
  activeId,
  onOpen,
  onNew,
  onSearch,
  onDelete,
  onSettings,
  problem,
  notes,
  showsAgents,
  connected,
  loading,
  isOpen,
  onToggle,
}: Props) {
  /** Projects whose entries are hidden, and those that show all of them. */
  const [shut, setShut] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const folders = projects?.folders;
  const groups = useMemo(
    () => groupByProject(entries, folders),
    [entries, folders],
  );

  const actions = [
    { Icon: IconPlus, label: "New Chat", onClick: onNew },
    ...(projects
      ? [{ Icon: IconFolder, label: "Add project", onClick: projects.add }]
      : []),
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
        className={`sidebar-item ${isActive ? "active" : ""} ${entry.dimmed ? "dimmed" : ""}`}
        onClick={() => onOpen(entry)}
      >
        {/* A keyboard needs something to press. */}
        <button
          type="button"
          className="sidebar-item-content"
          aria-current={isActive ? "page" : undefined}
        >
          <div className="sidebar-item-title">{entry.title}</div>
          <div className={`sidebar-item-meta ${status}`}>
            {describeEntry(entry, showsAgents)}
          </div>
        </button>
        <div className="sidebar-item-right">
          {status === "running" && (
            <IconSpinner size={13} className="item-indicator" />
          )}
          {status === "waiting" && <span className="item-dot waiting" />}
          {hasUpdates && (
            <span className="item-dot" role="img" aria-label="New" />
          )}
          {/* Sessions belong to their agent. Porta does not delete them. */}
          {entry.kind !== "session" && !entry.damaged && (
            <Menu
              label="More options"
              items={[{ label: "Delete", onClick: () => onDelete(entry) }]}
            />
          )}
        </div>
      </div>
    );
  };

  const connection = connected ? "Connected" : "Disconnected";
  const said = notes.filter(Boolean);

  // ── Collapsed state: icon strip ──
  if (!isOpen) {
    return (
      <aside className="sidebar sidebar-collapsed">
        <div className="sidebar-collapsed-icons">
          <IconButton
            className="sidebar-icon-btn"
            icon={<IconMenu size={16} />}
            label="Expand sidebar"
            onClick={onToggle}
          />
          {actions.map(({ Icon, label, onClick }) => (
            <IconButton
              key={label}
              className="sidebar-icon-btn"
              icon={<Icon size={14} />}
              label={label}
              onClick={onClick}
            />
          ))}
        </div>
        <div className="sidebar-collapsed-bottom" title={connection} />
      </aside>
    );
  }

  // ── Open state ──
  return (
    <aside className="sidebar" id="sidebar">
      <div className="sidebar-header">
        <span className="sidebar-brand" title={connection}>
          Porta
        </span>
        <IconButton
          className="sidebar-icon-btn"
          icon={<IconMenu size={16} />}
          label="Collapse sidebar"
          onClick={onToggle}
        />
      </div>

      <div className="sidebar-actions">
        {actions.map(({ Icon, label, onClick }) => (
          <button
            key={label}
            type="button"
            className="sidebar-action-btn"
            onClick={onClick}
          >
            <span className="sidebar-action-icon">
              <Icon size={14} />
            </span>
            <span className="sidebar-action-label">{label}</span>
          </button>
        ))}
      </div>

      <div className="sidebar-list">
        {entries.length === 0 &&
          (loading ? (
            <div
              style={{ display: "flex", justifyContent: "center", padding: 20 }}
            >
              <Spinner />
            </div>
          ) : (
            problem && (
              <p className="sidebar-empty" role="alert">
                {problem}
              </p>
            )
          ))}
        {groups.map(({ project, entries: all, folder }) => {
          const name = folder
            ? `folder:${folder.id}`
            : `group:${project ?? ""}`;
          const isExpanded = expanded[name];
          const empty = folder && all.length === 0;
          return (
            <div key={name} className="workspace-group">
              <div className="workspace-group-row">
                <button
                  type="button"
                  className="workspace-group-header"
                  title={folder?.path}
                  aria-expanded={empty ? undefined : !shut[name]}
                  onClick={() =>
                    empty ? projects?.open(folder) : setShut(toggle(name))
                  }
                >
                  {empty ? (
                    <IconFolder size={12} />
                  ) : (
                    <span
                      className={`workspace-group-chevron ${shut[name] ? "collapsed" : ""}`}
                    >
                      ▾
                    </span>
                  )}
                  <span className="workspace-group-name">
                    {project ?? NO_PROJECT}
                    {folder && (
                      <span className="workspace-group-path">
                        <bdi dir="ltr">{folder.path}</bdi>
                      </span>
                    )}
                  </span>
                  <span className="workspace-group-count">{all.length}</span>
                </button>
                {folder && projects && (
                  <div className="project-actions">
                    <IconButton
                      className="sidebar-icon-btn"
                      icon={<IconPlus size={14} />}
                      label={`New chat in ${folder.path}`}
                      onClick={() => projects.open(folder)}
                    />
                    <Menu
                      label={`Project options for ${folder.path}`}
                      items={[
                        {
                          label: "Remove project",
                          onClick: () => projects.remove(folder),
                        },
                      ]}
                    />
                  </div>
                )}
              </div>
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
        {said.length > 0 && (
          <div className="list-note" role="status">
            {said.join(" ")}
          </div>
        )}
      </div>
    </aside>
  );
}
