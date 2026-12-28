import { useState } from "react";
import type { NativeSession } from "../contract";
import { useSearch } from "../hooks/useSearch";
import type { SidebarEntry } from "../transforms/sidebarEntries";
import { hideKeyboard } from "../utils/hideKeyboard";
import { IconSearch, IconX } from "./Icons";
import { Spinner } from "./ui/Busy";
import { Modal } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";

interface Props {
  /** What the list has. */
  entries: SidebarEntry[];
  nameOf: (session: NativeSession) => string;
  /** Whether it matters who takes part. */
  showsAgents: boolean;
  onOpen: (entry: SidebarEntry) => void;
  onClose: () => void;
}

/** Finds conversations, threads and sessions by title and text. */
export function SearchModal({
  entries,
  nameOf,
  showsAgents,
  onOpen,
  onClose,
}: Props) {
  const [query, setQuery] = useState("");
  const text = query.trim();
  const { results, missing, searching } = useSearch(text, entries, nameOf);

  return (
    <Modal
      className="search-modal-overlay"
      label="Search"
      startsWithField
      onClose={onClose}
    >
      <div className="search-modal">
        <div className="search-modal-header">
          <IconSearch size={16} className="search-modal-icon" />
          <input
            className="search-modal-input"
            type="text"
            aria-label="Search"
            placeholder="Search conversations..."
            value={query}
            onChange={({ target }) => setQuery(target.value)}
          />
          <IconButton
            className="search-modal-close"
            icon={<IconX size={13} />}
            label="Close"
            onClick={onClose}
          />
        </div>
        <div className="search-modal-results" onTouchMove={hideKeyboard}>
          {results.map(({ entry, project, snippets, matchCount }) => (
            <button
              key={entry.key}
              type="button"
              className="search-result-item"
              onClick={() => {
                onOpen(entry);
                onClose();
              }}
            >
              <div className="search-result-title">{entry.title}</div>
              <div className="search-result-snippets">
                {snippets.map((snippet, i) => (
                  <div key={i} className="search-result-snippet">
                    {snippet}
                  </div>
                ))}
              </div>
              <div className="search-result-meta">
                {[
                  matchCount !== undefined &&
                    `${matchCount} ${matchCount === 1 ? "match" : "matches"}`,
                  showsAgents && entry.agents.join(", "),
                  showsAgents && project,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </button>
          ))}
          {searching ? (
            <div className="search-modal-status">
              <Spinner />
            </div>
          ) : (
            results.length === 0 && (
              <div className="search-modal-status">
                {text
                  ? `No results for "${text}"`
                  : "Type to search across all conversations"}
              </div>
            )
          )}
          {missing.length > 0 && (
            <div className="list-note">{missing.join(" ")}</div>
          )}
        </div>
      </div>
    </Modal>
  );
}
