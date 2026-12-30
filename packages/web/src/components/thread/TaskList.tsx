import {
  toTree,
  type BoardTask,
  type TaskNode,
} from "../../transforms/taskBoard";
import { TaskButton } from "./TaskButton";

interface Props {
  tasks: BoardTask[];
  /** The task that was open last. The focus goes back there. */
  lastId?: string;
  onSelect: (id: string) => void;
}

/** All tasks, each with its subtasks below it. */
export const TaskList = ({ tasks, ...rest }: Props) => (
  <Branch nodes={toTree(tasks)} {...rest} />
);

interface BranchProps extends Omit<Props, "tasks"> {
  nodes: TaskNode[];
}

const Branch = ({ nodes, lastId, onSelect }: BranchProps) => (
  <ul className="task-tree">
    {nodes.map(({ task, children }) => (
      <li key={task.id}>
        <TaskButton
          task={task}
          autoFocus={task.id === lastId}
          onClick={() => onSelect(task.id)}
        >
          {children.length > 0 && <Parts nodes={children} />}
        </TaskButton>
        {children.length > 0 && (
          <Branch nodes={children} lastId={lastId} onSelect={onSelect} />
        )}
      </li>
    ))}
  </ul>
);

/** How many subtasks are done, for example "1/3". */
const Parts = ({ nodes }: { nodes: TaskNode[] }) => {
  const done = nodes.filter(({ task }) => task.done).length;
  const words = `${done} of ${nodes.length} subtasks done`;
  return (
    <span className="task-parts" role="img" aria-label={words} title={words}>
      {done}/{nodes.length}
    </span>
  );
};
