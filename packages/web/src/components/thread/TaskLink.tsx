import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { WorkTask } from "../../contract";

interface Links {
  tasks?: WorkTask[];
  onShow: (id: string) => void;
}

const context = createContext<Links | null>(null);

export function TaskLinks({
  tasks,
  onShow,
  children,
}: Links & { children: ReactNode }) {
  const value = useMemo(() => ({ tasks, onShow }), [tasks, onShow]);
  return <context.Provider value={value}>{children}</context.Provider>;
}

/** Task and activity can be opened independently, from the same line. */
export function TaskLink({
  id,
  children,
}: {
  id?: string;
  children?: ReactNode;
}) {
  const links = useContext(context);
  const task = id && links?.tasks?.find((t) => t.id === id);
  if (!links || !task) return children;
  return (
    <div className="task-turn">
      <button
        type="button"
        className="text-btn"
        title={task.title}
        onClick={() => links.onShow(task.id)}
      >
        <span>
          {task.id} · {task.title}
        </span>
      </button>
      {children}
    </div>
  );
}
