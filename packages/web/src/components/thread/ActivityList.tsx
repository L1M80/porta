import { memo, useId } from "react";
import type { RunActivity, ThreadApproval } from "../../contract";
import { itemsToMessages } from "../../transforms/itemsToMessages";
import { RequestNote, StepList } from "../StepList";
import { ChildIndex } from "./ChildIndex";
import { ActivityActions } from "./Results";

interface Props {
  activity: RunActivity[];
  isLive?: boolean;
  approvals: ThreadApproval[];
  /** Name of the agent's machine, unless it is the one of the server. */
  machine?: string;
}

/**
 * What an agent does before it answers, step by step. While it writes, its draft
 * changes many times a second. The steps do not depend on that.
 */
export const ActivityList = memo(function ActivityList({
  activity,
  isLive = false,
  approvals,
  machine,
}: Props) {
  const prefix = useId();
  // A request says all that there is to say about the step that asks.
  const isAsking = approvals.some(({ status }) => status === "pending");
  const steps = isAsking
    ? activity.filter(({ item }) => item.status !== "waiting")
    : activity;
  const entries = itemsToMessages(
    steps.map(({ item }) => item),
    0,
  );
  return (
    <>
      <ChildIndex activity={steps} prefix={prefix} isLive={isLive} />
      <StepList
        entries={entries}
        idOf={({ stepIndex }) => steps[stepIndex].id}
        machine={machine}
        withResult={({ stepIndex }, card) => (
          <div
            key={card.key}
            id={prefix + stepIndex}
            tabIndex={-1}
            className="result-step"
          >
            {card}
            <ActivityActions entry={steps[stepIndex]} />
          </div>
        )}
      />
      {approvals.map((approval) => (
        <RequestNote
          key={approval.id}
          end={decisionOf(approval)}
          request={approval.request}
        />
      ))}
    </>
  );
});

const DECISIONS: Record<ThreadApproval["status"], string> = {
  pending: "Waiting for you",
  allowed: "You allowed",
  denied: "You denied",
  answered: "You answered",
  expired: "Closed without an answer",
};

/** Porta only has the word of the agent's machine for it. */
const REPORTED: Partial<typeof DECISIONS> = {
  allowed: "Reported as allowed",
  denied: "Reported as denied",
  answered: "Reported as answered",
};

function decisionOf({ status, resolution, resolvedBy }: ThreadApproval) {
  const decision = (!resolvedBy && REPORTED[status]) || DECISIONS[status];
  return resolution ? `${decision} (${resolution})` : decision;
}
