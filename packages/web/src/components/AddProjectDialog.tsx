import { useEffect, useRef, useState } from "react";
import { projectsApi } from "../api/threads";
import type { FolderListing, FolderProject } from "../contract";
import { describeError } from "../utils/describeError";
import { lastPathSegment } from "../utils/workspaceNames";
import { IconChevronLeft, IconFolder } from "./Icons";
import { Dialog } from "./ui/Dialog";
import { Field, TextField } from "./ui/Field";
import { Problem } from "./ui/Problem";

interface Props {
  onAdded: (folder: FolderProject) => void;
  onClose: () => void;
}

/** The file picker of a phone would show the wrong machine. */
export function AddProjectDialog({ onAdded, onClose }: Props) {
  const [path, setPath] = useState("~");
  const [opening, setOpening] = useState<string | undefined>("~");
  const [listing, setListing] = useState<FolderListing>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!opening) return;
    let left = false;
    void projectsApi.browse(opening).then(
      (result) => {
        if (left) return;
        setListing(result);
        setPath(result.path);
        setOpening(undefined);
      },
      (err) => {
        if (left) return;
        setError(describeError(err));
        setOpening(undefined);
      },
    );
    return () => {
      left = true;
    };
  }, [opening]);

  useEffect(() => {
    if (listing && field.current)
      field.current.scrollLeft = field.current.scrollWidth;
  }, [listing]);

  const add = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const project = await projectsApi.add(path);
      // If the dialog closed in the meantime, do not navigate away.
      if (field.current) onAdded(project);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const change = (next: string, browse = false) => {
    setPath(next);
    setListing(undefined);
    setError(undefined);
    setOpening(browse ? next : undefined);
  };

  return (
    <Dialog title="Add project" isForm onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (path && !busy) change(path, true);
        }}
      >
        <Field label="Folder on the machine running Porta">
          <div className="field-row">
            <TextField
              ref={field}
              label="Project folder"
              placeholder="~/work/project"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              value={path}
              disabled={busy}
              onChange={(event) => change(event.target.value)}
            />
            <button
              className="main-header-btn"
              type="submit"
              disabled={!path || !!opening || busy}
            >
              Open
            </button>
          </div>
        </Field>
        <div className="folder-browser" aria-label="Folders" role="group">
          {opening ? (
            <span className="hint" role="status">
              Loading folders…
            </span>
          ) : listing ? (
            <>
              {listing.parent && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => change(listing.parent!, true)}
                >
                  <IconChevronLeft size={14} /> Up one level
                </button>
              )}
              {listing.folders.map((folder) => (
                <button
                  key={folder.path}
                  type="button"
                  disabled={busy}
                  onClick={() => change(folder.path, true)}
                >
                  <IconFolder size={14} /> {folder.name}
                </button>
              ))}
              {!listing.folders.length && (
                <span className="hint">No visible subfolders</span>
              )}
              {listing.truncated && (
                <span className="hint">
                  More folders available. Enter a path to open one.
                </span>
              )}
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => change("~", true)}
            >
              <IconFolder size={14} /> Home folder
            </button>
          )}
        </div>
        {error ? (
          <Problem>{error}</Problem>
        ) : listing ? (
          <span className="folder-preview" role="status">
            Project name: <strong>{lastPathSegment(listing.path)}</strong>
          </span>
        ) : (
          <span className="hint">
            Choose a folder above or enter its full path. No workspace needed.
          </span>
        )}
        <div className="modal-actions">
          <button
            className="modal-btn modal-btn-secondary"
            type="button"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="modal-btn modal-btn-primary"
            type="button"
            disabled={!path || busy || !!opening}
            onClick={() => void add()}
          >
            Add project
          </button>
        </div>
      </form>
    </Dialog>
  );
}
