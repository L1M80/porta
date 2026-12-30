import { changesSince, type BoardTask } from "../../transforms/taskBoard";
import { joinNames } from "../../utils/agents";
import { Problem } from "../ui/Problem";

interface Props {
  /** The version that the human has seen. */
  seen: BoardTask;
  /** The task as it is now. */
  task: BoardTask;
  onLoadLatest: () => void;
  onKeepMine: () => void;
}

/** Somebody else was faster. Only the human says what becomes of their text. */
export function TaskChanged({ seen, task, onLoadLatest, onKeepMine }: Props) {
  if (task.isHeld)
    return <Problem>{task.id} already has a run in progress.</Problem>;
  const changes = changesSince(seen, task);
  return (
    <Problem>
      {task.id} has changed since you opened it
      {changes.length > 0 && `: ${joinNames(changes)}`}.
      <div className="field-row">
        <button type="button" className="main-header-btn" onClick={onKeepMine}>
          Keep mine
        </button>
        <button
          type="button"
          className="main-header-btn"
          onClick={onLoadLatest}
        >
          Load latest
        </button>
      </div>
    </Problem>
  );
}
