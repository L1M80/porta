import { memo } from "react";
import type { RunActivity, ThreadApproval } from "../../contract";
import { itemsToMessages } from "../../transforms/itemsToMessages";
import { RequestNote, StepList } from "../StepList";

interface Props {
  activity: RunActivity[];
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
  approvals,
  machine,
}: Props) {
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
      <StepList
        entries={entries}
        idOf={({ stepIndex }) => steps[stepIndex].id}
        machine={machine}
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
