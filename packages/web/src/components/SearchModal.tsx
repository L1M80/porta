import { useState } from "react";
import type { NativeSession } from "../contract";
import { useSearch } from "../hooks/useSearch";
import type { SidebarEntry } from "../transforms/sidebarEntries";
import { hideKeyboard } from "../utils/hideKeyboard";
import { EntryText } from "./EntryText";
import { IconSearch, IconX } from "./Icons";
import { Spinner } from "./ui/Busy";
import { Modal } from "./ui/Dialog";
import { TextField } from "./ui/Field";
import { IconButton } from "./ui/IconButton";

interface Props {
  /** What the list has. */
  entries: SidebarEntry[];
  nameOf: (session: NativeSession) => string;
  onOpen: (entry: SidebarEntry) => void;
  onClose: () => void;
}

/** Finds conversations, threads and sessions by title and text. */
export function SearchModal({ entries, nameOf, onOpen, onClose }: Props) {
  const [query, setQuery] = useState("");
  const text = query.trim();
  const { results, missing, searching } = useSearch(text, entries, nameOf);

  return (
    <Modal className="search" label="Search" onClose={onClose}>
      <div className="search-content">
        <header className="search-header">
          <IconSearch size={16} />
          <TextField
            label="Search"
            placeholder="Search conversations…"
            value={query}
            onChange={({ target }) => setQuery(target.value)}
          />
          <IconButton
            icon={<IconX size={14} />}
            label="Close"
            onClick={onClose}
          />
        </header>
        <div className="search-results" onTouchMove={hideKeyboard}>
          {results.map(({ entry, project, snippets }) => (
            <button
              key={entry.key}
              type="button"
              className="search-result"
              onClick={() => {
                onOpen(entry);
                onClose();
              }}
            >
              <EntryText entry={entry} project={project} />
              {snippets.map((snippet, i) => (
                <span key={i} className="search-snippet one-line">
                  {snippet}
                </span>
              ))}
            </button>
          ))}
          {searching ? (
            <div className="list-state">
              <Spinner />
            </div>
          ) : (
            results.length === 0 && (
              <div className="list-state">
                {text
                  ? `No results for “${text}”`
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
