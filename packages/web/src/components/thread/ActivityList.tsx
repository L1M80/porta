import type { RunActivity, ThreadApproval } from "../../contract";
import { itemsToMessages } from "../../transforms/itemsToMessages";
import { ItemCard } from "../ItemCards";
import { MarkdownContent } from "../MarkdownContent";

interface Props {
  activity: RunActivity[];
  approvals: ThreadApproval[];
  /** Name of the agent's machine, unless it is the one of the server. */
  machine?: string;
}

/** What an agent did before it answered, step by step. */
export function ActivityList({ activity, approvals, machine }: Props) {
  const entries = itemsToMessages(
    activity.map(({ item }) => item),
    0,
  );
  const decided = approvals.filter(({ status }) => status !== "pending");
  return (
    <>
      {entries.map((entry) => {
        const { id } = activity[entry.stepIndex];
        return entry.role === "system" ? (
          <ItemCard
            key={`${id}-${entry.item.kind}`}
            item={entry.item}
            machine={machine}
          />
        ) : (
          // Only the answer is a message.
          <div key={`${id}-said`} className="note message-body">
            <MarkdownContent text={entry.content} machine={machine} />
          </div>
        );
      })}
      {decided.map((approval) => (
        <Decision key={approval.id} approval={approval} />
      ))}
    </>
  );
}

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

function Decision({ approval }: { approval: ThreadApproval }) {
  const { request, resolution, resolvedBy, status } = approval;
  const reported = resolvedBy ? undefined : REPORTED[status];
  return (
    <div className="note">
      {reported ?? DECISIONS[status]}
      {resolution && ` (${resolution})`}: {request.title}{" "}
      {request.subject && <code>{request.subject}</code>}
    </div>
  );
}
