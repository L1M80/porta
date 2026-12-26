import { useState } from "react";
import { useSearch, type SearchResult } from "../hooks/useSearch";
import { IconSearch, IconX } from "./Icons";

interface Props {
  onOpen: (target: SearchResult["target"]) => void;
  onClose: () => void;
}

/** Finds conversations and threads by title and text. */
export function SearchModal({ onOpen, onClose }: Props) {
  const [query, setQuery] = useState("");
  const { results, searching } = useSearch(query.trim());

  return (
    <div className="search-modal-overlay" onClick={onClose}>
      <div
        className="search-modal"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <div className="search-modal-header">
          <IconSearch size={16} className="search-modal-icon" />
          <input
            className="search-modal-input"
            type="text"
            placeholder="Search conversations..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
          <button className="search-modal-close" onClick={onClose}>
            <IconX size={13} />
          </button>
        </div>
        <div className="search-modal-results">
          {results.map(({ key, title, snippets, detail, target }) => (
            <button
              key={key}
              className="search-result-item"
              onClick={() => {
                onOpen(target);
                onClose();
              }}
            >
              <div className="search-result-title">{title}</div>
              <div className="search-result-snippets">
                {snippets.map((s, i) => (
                  <div key={i} className="search-result-snippet">
                    {s}
                  </div>
                ))}
              </div>
              <div className="search-result-meta">{detail}</div>
            </button>
          ))}
          {searching ? (
            <div className="search-modal-status">
              <div className="loading-spinner" />
            </div>
          ) : (
            results.length === 0 && (
              <div className="search-modal-status">
                {query.trim()
                  ? `No results for "${query}"`
                  : "Type to search across all conversations"}
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}
