import { useMemo } from "react";
import type {
  ActivityItem,
  ItemStatus,
  RunActivity,
  ThreadApproval,
} from "../../contract";
import { renderMarkdown } from "../../utils/markdown";
import {
  IconEye,
  IconFileSearch,
  IconFolder,
  IconList,
  IconSearch,
  IconTerminal,
} from "../Icons";
import { CommandCard, FileChangeCard, SubagentCard } from "../ItemCards";
import { MarkdownContent } from "../MarkdownContent";

const TOOL_ICONS = {
  search: IconSearch,
  read: IconEye,
  outline: IconList,
  inspect: IconFileSearch,
  list: IconFolder,
  web: IconSearch,
  other: IconTerminal,
};

/** What an agent did before it answered, step by step. */
export function ActivityList({
  activity,
  approvals,
  machine,
}: {
  activity: RunActivity[];
  approvals: ThreadApproval[];
  /** Name of the agent's machine, unless it is the one of the server. */
  machine?: string;
}) {
  const decided = approvals.filter(({ status }) => status !== "pending");
  return (
    <div className="run-activity">
      {activity.map(({ id, item }) => (
        <Step key={id} item={item} machine={machine} />
      ))}
      {decided.map((approval) => (
        <Decision key={approval.id} approval={approval} />
      ))}
    </div>
  );
}

/** Without this, an edit that was refused looks like one that was made. */
const UNDONE: Partial<Record<ItemStatus, string>> = {
  failed: "Failed",
  canceled: "Canceled",
  interrupted: "Interrupted",
};

interface StepProps {
  item: ActivityItem;
  machine?: string;
}

function Step({ item, machine }: StepProps) {
  const undone = item.status && UNDONE[item.status];
  return (
    <>
      <Activity item={item} machine={machine} />
      {undone && <div className="run-step-undone">{undone}</div>}
    </>
  );
}

function Activity({ item, machine }: StepProps) {
  switch (item.kind) {
    case "command":
      return <CommandCard item={item} />;
    case "file_change":
      return <FileChangeCard item={item} />;
    case "subagent":
      return <SubagentCard item={item} />;
    case "agent_message":
      return (
        <Note text={item.text || item.reasoning || ""} machine={machine} />
      );
    case "tool": {
      const Icon = TOOL_ICONS[item.category];
      return (
        <div className="chat-block step-card info-card">
          <div className="step-card-header">
            <span className="step-card-icon">
              <Icon size={12} />
            </span>
            <OneLine text={item.summary} machine={machine} />
          </div>
        </div>
      );
    }
  }
}

interface TextProps {
  text: string;
  machine?: string;
}

function OneLine({ text, machine }: TextProps) {
  const html = useMemo(() => renderMarkdown(text, machine), [text, machine]);
  return (
    <span
      className="info-card-text"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function Note({ text, machine }: TextProps) {
  const html = useMemo(() => renderMarkdown(text, machine), [text, machine]);
  if (!text.trim()) return null;
  return (
    <div className="run-note">
      <MarkdownContent html={html} />
    </div>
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
    <div className="run-decision">
      {reported ?? DECISIONS[status]}
      {resolution && ` (${resolution})`}: {request.title}{" "}
      {request.subject && <code>{request.subject}</code>}
    </div>
  );
}
