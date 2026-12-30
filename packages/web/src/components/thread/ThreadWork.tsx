import { useCallback, useState, type ReactNode } from "react";
import type { EnvironmentInfo } from "../../contract";
import { useRunActivity } from "../../hooks/useRunActivity";
import { ACTIVITY, type WorkPanel } from "../../hooks/useWorkPanel";
import type { ThreadState } from "../../transforms/threadState";
import { PageState } from "../ui/PageState";
import { WorkLayout, type WorkTab } from "../WorkLayout";
import { ThreadActivity } from "./ThreadActivity";
import { TaskBoard } from "./TaskBoard";
import { TaskLinks } from "./TaskLink";
import { ArtifactList, ThreadResults } from "./Results";

interface Props {
  threadId: string;
  /** Missing until the thread has loaded, and when it is gone. */
  state: ThreadState | null;
  environments: EnvironmentInfo[];
  work: WorkPanel;
  onQuote?: (id: string, quote: string) => void;
  /** The conversation. */
  children: ReactNode;
}

/** A thread, and the panel with everything that its agents work on. */
export function ThreadWork({
  threadId,
  state,
  environments,
  work,
  onQuote,
  children,
}: Props) {
  const [selected, select] = useState<string>();
  const { showTab } = work;
  const showTask = useCallback(
    (id: string) => {
      select(id);
      showTab("tasks");
    },
    [showTab],
  );
  const run =
    work.turn && work.tab === ACTIVITY ? state?.runs[work.turn] : undefined;
  const { retry, ...steps } = useRunActivity(
    threadId,
    run,
    run && state?.activity[run.id],
  );

  const activity: WorkTab = {
    id: ACTIVITY,
    label: "Activity",
    content:
      state &&
      (run ? (
        <ThreadActivity
          {...steps}
          state={state}
          environments={environments}
          run={run}
          onShowTurn={work.showTurn}
          onRetry={retry}
        />
      ) : (
        <PageState kind="empty" text="No activity yet" />
      )),
  };
  const tabs: [WorkTab, ...WorkTab[]] = [activity];
  if (state?.tasks)
    tabs.unshift({
      id: "tasks",
      label: "Tasks",
      keepMounted: true,
      content: (
        <TaskBoard
          state={state}
          environments={environments}
          selectedId={selected}
          onSelect={select}
          onRun={work.showTurn}
        />
      ),
    });
  if (state?.artifacts)
    tabs.push({
      id: "artifacts",
      label: "Artifacts",
      content: (
        <ArtifactList state={state} onTask={showTask} onRun={work.showTurn} />
      ),
    });
  const layout = (
    <TaskLinks tasks={state?.tasks} onShow={showTask}>
      <WorkLayout work={work} tabs={tabs}>
        {children}
      </WorkLayout>
    </TaskLinks>
  );
  return state && onQuote ? (
    <ThreadResults
      state={state}
      onQuote={onQuote}
      onPinned={() => showTab("artifacts")}
    >
      {layout}
    </ThreadResults>
  ) : (
    layout
  );
}
