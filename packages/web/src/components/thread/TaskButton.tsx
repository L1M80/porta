import type { ComponentProps } from "react";
import type { BoardTask, TaskTone } from "../../transforms/taskBoard";
import {
  IconAlertTriangle,
  IconCheck,
  IconLock,
  IconMessageCircle,
  IconSpinner,
} from "../Icons";
import { AgentDot } from "../ui/AgentName";

const ICONS: Record<Exclude<TaskTone, "open">, typeof IconCheck> = {
  blocked: IconLock,
  active: IconSpinner,
  asking: IconMessageCircle,
  failed: IconAlertTriangle,
  done: IconCheck,
};

/** A sign for the state of a task. The words for it stand nearby. */
export const TaskMark = ({ tone }: { tone: TaskTone }) => {
  const Icon = tone === "open" ? undefined : ICONS[tone];
  return (
    <span className="task-mark" aria-hidden="true">
      {Icon ? <Icon size={12} /> : <span className="task-ring" />}
    </span>
  );
};

interface Props extends ComponentProps<"button"> {
  task: BoardTask;
  node?: boolean;
}

/** A task in short. The button opens it. */
export const TaskButton = ({ task, node, children, ...rest }: Props) => {
  const { id, title, tone, label, driver } = task;
  const reviewing =
    task.reviewer &&
    (task.isHeld ? task.run?.role === "reviewer" : !!task.reviewOf);
  const assignee = reviewing ? task.reviewer : driver;
  const assigned =
    assignee && (reviewing ? "Reviewer: " : "Driver: ") + assignee.name;
  return (
    <button
      type="button"
      className={node ? "task-node" : "task-row"}
      data-tone={tone}
      title={title}
      {...rest}
    >
      <TaskMark tone={tone} />
      <span className="task-id">{id}</span>
      <span className="task-title">{title}</span>
      {children}
      <span className="task-label">{label}</span>
      <span className="task-driver">
        {assignee && (
          <span role="img" aria-label={assigned} title={assigned}>
            <AgentDot adapterId={assignee.agent?.adapterId} />
            {node && <span className="task-owner">{assignee.name}</span>}
          </span>
        )}
      </span>
    </button>
  );
};
