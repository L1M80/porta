import type { ReactNode } from "react";
import type { EnvironmentInfo } from "../../contract";
import { useRunActivity } from "../../hooks/useRunActivity";
import { ACTIVITY, type WorkPanel } from "../../hooks/useWorkPanel";
import type { ThreadState } from "../../transforms/threadState";
import { PageState } from "../ui/PageState";
import { WorkLayout, type WorkTab } from "../WorkLayout";
import { ThreadActivity } from "./ThreadActivity";

interface Props {
  threadId: string;
  /** Missing until the thread has loaded, and when it is gone. */
  state: ThreadState | null;
  environments: EnvironmentInfo[];
  work: WorkPanel;
  /** The conversation. */
  children: ReactNode;
}

/** A thread, and the panel with everything that its agents work on. */
export function ThreadWork({
  threadId,
  state,
  environments,
  work,
  children,
}: Props) {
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
  return (
    <WorkLayout work={work} tabs={[activity]}>
      {children}
    </WorkLayout>
  );
}
