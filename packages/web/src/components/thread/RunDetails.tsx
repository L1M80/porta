import { useState } from "react";
import { threadsApi } from "../../api/threads";
import type { Run, RunActivity, ThreadApproval } from "../../contract";
import { useAction } from "../../hooks/useAction";
import { Chevron } from "../StepCard";
import { Problem } from "../ui/Problem";
import { ActivityList } from "./ActivityList";

interface Props {
  threadId: string;
  run: Run;
  approvals: ThreadApproval[];
  /** Name of the agent's machine, unless it is the one of the server. */
  machine?: string;
}

/** The steps of a finished run, loaded when the reader wants to see them. */
export function RunDetails({ threadId, run, approvals, machine }: Props) {
  const [open, setOpen] = useState(false);
  const [activity, setActivity] = useState<RunActivity[]>();
  const { problem, run: act } = useAction();
  const { steps = 0 } = run;
  if (steps === 0 && approvals.length === 0) return null;

  const toggle = () => {
    setOpen(!open);
    if (open || activity || steps === 0) return;
    void act(async () =>
      setActivity((await threadsApi.runActivity(threadId, run.id)).activity),
    );
  };

  return (
    <>
      <button
        type="button"
        className="text-btn"
        aria-expanded={open}
        onClick={toggle}
      >
        {steps === 0 ? "Requests" : steps === 1 ? "1 step" : `${steps} steps`}
        <Chevron isOpen={open} />
      </button>
      {open && problem && <Problem>{problem}</Problem>}
      {open && (
        <ActivityList
          activity={activity ?? NO_ACTIVITY}
          approvals={approvals}
          machine={machine}
        />
      )}
    </>
  );
}

const NO_ACTIVITY: RunActivity[] = [];
