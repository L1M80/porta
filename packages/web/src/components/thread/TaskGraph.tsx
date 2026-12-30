import { useMemo, useState } from "react";
import type { BoardTask } from "../../transforms/taskBoard";
import {
  layOutTasks,
  NODE_HEIGHT,
  NODE_WIDTH,
} from "../../transforms/taskGraph";
import { joinNames } from "../../utils/agents";
import { TaskButton } from "./TaskButton";

/** How much wider than drawn it can get, where the panel has the room. */
const MAX_STRETCH = 1.6;
/** How a link looks, from back to front. "near" is one of the task in focus. */
const LOOKS = ["done", "open", "near"];

interface Props {
  tasks: BoardTask[];
  /** The task that was open last. The focus goes back there. */
  lastId?: string;
  onSelect: (id: string) => void;
}

/** Which task waits for which. It only has the links that the human has set. */
export function TaskGraph({ tasks, lastId, onSelect }: Props) {
  const { width, height, nodes, links, alone } = useMemo(
    () => layOutTasks(tasks),
    [tasks],
  );
  /** The task whose links stand out. */
  const [near, setNear] = useState<string>();
  const done = new Set(tasks.flatMap((task) => (task.done ? task.id : [])));
  const drawn = links
    .map((link) => {
      const isNear = link.from === near || link.to === near;
      const look = isNear ? "near" : done.has(link.from) ? "done" : "open";
      return { ...link, look };
    })
    .sort((a, b) => LOOKS.indexOf(a.look) - LOOKS.indexOf(b.look));
  /** All links to a task end in one tip. It looks like the one in front. */
  const tipOf = (id: string) =>
    drawn.filter(({ to }) => to === id).at(-1)?.look;
  const share = (part: number) => `${(100 * part) / width}%`;

  const node = (task: BoardTask) => {
    const { id, title, dependsOn } = task;
    return (
      <TaskButton
        task={task}
        className="task-node"
        title={
          dependsOn.length > 0
            ? `${title}\nDepends on ${joinNames(dependsOn)}`
            : title
        }
        autoFocus={id === lastId}
        onClick={() => onSelect(id)}
        onPointerEnter={() => setNear(id)}
        onPointerLeave={() => setNear(undefined)}
        onFocus={() => setNear(id)}
        onBlur={() => setNear(undefined)}
      />
    );
  };

  return (
    <>
      {links.length > 0 && (
        <div className="task-graph">
          <div
            className="task-canvas"
            style={{ height, minWidth: width, maxWidth: width * MAX_STRETCH }}
          >
            {/* It is stretched to the width of the panel, like the tasks. */}
            <svg
              viewBox={`0 0 ${width} ${height}`}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {drawn.map(({ from, to, look, path }) => (
                <path
                  key={`${from}-${to}`}
                  className="task-link"
                  data-from={from}
                  data-to={to}
                  data-look={look}
                  d={path}
                />
              ))}
            </svg>
            <ol>
              {nodes.map(({ task, x, y }) => (
                <li
                  key={task.id}
                  data-look={tipOf(task.id)}
                  style={{
                    top: y,
                    height: NODE_HEIGHT,
                    left: share(x - NODE_WIDTH / 2),
                    width: share(NODE_WIDTH),
                  }}
                >
                  {node(task)}
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
      {alone.length > 0 && (
        <div className="task-alone">
          <h3 className="hint">No dependencies</h3>
          <ul>
            {alone.map((task) => (
              <li key={task.id}>{node(task)}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
