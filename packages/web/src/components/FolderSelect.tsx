import { useState } from "react";
import type { ProjectFolder } from "../transforms/projectFolders";

const OTHER = "other";

interface Props {
  folders: ProjectFolder[];
  /** Absolute path on the agent's machine. */
  value: string;
  onChange: (path: string) => void;
}

/** Chooses the folder an agent works in: a known project, or any path. */
export function FolderSelect({ folders, value, onChange }: Props) {
  const [writing, setWriting] = useState(false);
  const isKnown = folders.some(({ path }) => path === value);
  const showInput = writing || (value !== "" && !isKnown);
  // Copies of one project, such as worktrees, have the same name.
  const isUnique = (name: string) =>
    folders.filter((folder) => folder.name === name).length === 1;

  return (
    <div className="folder-select">
      <select
        className="settings-select"
        aria-label="Folder"
        value={showInput ? OTHER : value}
        onChange={({ target }) => {
          setWriting(target.value === OTHER);
          onChange(target.value === OTHER ? "" : target.value);
        }}
      >
        {!value && !showInput && <option value="">Choose a folder</option>}
        {folders.map(({ name, path }) => (
          <option key={path} value={path}>
            {isUnique(name) ? name : `${name} (${path})`}
          </option>
        ))}
        <option value={OTHER}>Other folder…</option>
      </select>
      {showInput ? (
        <input
          type="text"
          className="text-field"
          aria-label="Path of the folder"
          placeholder="/path/to/project"
          spellCheck={false}
          autoCapitalize="off"
          value={value}
          onChange={({ target }) => onChange(target.value)}
        />
      ) : (
        value && <code className="folder-path">{value}</code>
      )}
    </div>
  );
}
