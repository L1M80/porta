import { useState } from "react";
import type { ProjectFolder } from "../transforms/projectFolders";
import { lastPathSegment } from "../utils/workspaceNames";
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
  const showInput = allowsOther && writing;
  // One from before can be missing in the list, or the list is not there yet.
  const isMissing = value !== "" && !folders.some(({ path }) => path === value);
  const listed = isMissing
    ? [...folders, { name: lastPathSegment(value), path: value }]
    : folders;
  /** Copies of one project, such as worktrees, have the same name. */
  const isCopy = (name: string) =>
    listed.filter((folder) => folder.name === name).length > 1;
  const options = listed.map(({ name, path }) => ({
    value: path,
    label: name,
    note: isCopy(name) && path,
  }));
  /** Without its path, nobody could tell which folder it is. */
  const isUnclear = isMissing || isCopy(lastPathSegment(value));

  return (
    <div className="folder-select">
      <Select
        label="Folder"
        icon={<IconFolder size={12} />}
        options={
          allowsOther
            ? [...options, { value: OTHER, label: "Other folder…" }]
            : options
        }
        value={showInput ? OTHER : value}
        placeholder={placeholder}
        title={value || undefined}
        disabled={!allowsOther && folders.length === 0}
        onChange={(path) => {
          setWriting(path === OTHER);
          if (path !== OTHER) onChange(path);
          // Somebody goes on writing the path of a folder that is not listed.
          else if (!isMissing) onChange("");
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
        isUnclear && (
          <code className="folder-path one-line" title={value}>
            {value}
          </code>
        )
      )}
    </div>
  );
}
