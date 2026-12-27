import { useState } from "react";
import type { ProjectFolder } from "../transforms/projectFolders";
import { IconFolder } from "./Icons";
import { TextField } from "./ui/Field";
import { Select } from "./ui/Select";

const OTHER = "other";

interface Props {
  folders: ProjectFolder[];
  /** Absolute path on the agent's machine. */
  value: string;
  onChange: (path: string) => void;
  /** Whether the agent can work outside of the known folders. */
  allowsOther?: boolean;
  /** Shown while no folder is chosen. */
  placeholder?: string;
}

/** Chooses the folder an agent works in: a known project, or any path. */
export function FolderSelect({
  folders,
  value,
  onChange,
  allowsOther = true,
  placeholder = "Choose a folder",
}: Props) {
  const [writing, setWriting] = useState(false);
  const isKnown = folders.some(({ path }) => path === value);
  const showInput = allowsOther && (writing || (value !== "" && !isKnown));
  // Copies of one project, such as worktrees, have the same name.
  const isUnique = (name: string) =>
    folders.filter((folder) => folder.name === name).length === 1;
  const options = folders.map(({ name, path }) => ({
    value: path,
    label: isUnique(name) ? name : `${name} (${path})`,
    short: name,
  }));

  return (
    <div className="folder-select">
      <Select
        label="Folder"
        icon={<IconFolder size={13} />}
        options={
          allowsOther
            ? [...options, { value: OTHER, label: "Other folder…" }]
            : options
        }
        value={showInput ? OTHER : value}
        placeholder={placeholder}
        disabled={!allowsOther && folders.length === 0}
        onChange={(path) => {
          setWriting(path === OTHER);
          onChange(path === OTHER ? "" : path);
        }}
      />
      {showInput ? (
        <TextField
          label="Path of the folder"
          placeholder="/path/to/project"
          spellCheck={false}
          autoCapitalize="off"
          value={value}
          onChange={({ target }) => onChange(target.value)}
        />
      ) : (
        <code className="folder-path one-line" title={value}>
          {value}
        </code>
      )}
    </div>
  );
}
