/** What an agent does. It looks the same in a chat and in a thread. */

import { memo, useState } from "react";
import type {
  ApprovalRequest,
  ApprovalResponse,
  CommandItem,
  DiffLine,
  FileChangeItem,
  FileOperation,
  ItemStatus,
  SubagentItem,
  ToolCategory,
} from "../contract";
import { pathFromUri } from "../transforms/projectFolders";
import { endOf, endOfSubagent } from "../transforms/stepEnd";
import type { CardItem, ToolCalls } from "../types";
import { lastPathSegment } from "../utils/workspaceNames";
import { ApprovalCard } from "./ApprovalCard";
import { CommandCard } from "./CommandCard";
import {
  IconAlertTriangle,
  IconEye,
  IconFile,
  IconFileSearch,
  IconFileText,
  IconFolder,
  IconList,
  IconPencil,
  IconSearch,
  IconUsers,
} from "./Icons";
import { MarkdownContent } from "./MarkdownContent";
import { InfoCard, StepCard, StepToggle } from "./StepCard";

export type RespondToApproval = (
  approvalId: string,
  response: ApprovalResponse,
) => Promise<void>;

interface ItemProps {
  item: CardItem;
  /** Name of the agent's machine, unless it is the one of the server. */
  machine?: string;
  /** Leave it out where requests do not stand among the steps. */
  onRespond?: RespondToApproval;
}

export const ItemCard = memo(function ItemCard({
  item,
  machine,
  onRespond,
}: ItemProps) {
  const ask = (
    request: ApprovalRequest,
    { status, output }: Pick<CommandItem, "status" | "output">,
  ) => (
    <ApprovalCard
      request={request}
      status={status}
      output={output}
      onRespond={onRespond && ((response) => onRespond(request.id, response))}
    />
  );
  switch (item.kind) {
    case "tools":
      return <ToolsCard item={item} machine={machine} />;
    case "command":
      return item.status === "waiting" && item.approval ? (
        ask(item.approval, item)
      ) : (
        <CommandCard {...item} />
      );
    case "file_change":
      return <FileChangeCard item={item} />;
    case "subagent":
      return <SubagentCard item={item} />;
    case "approval":
      return ask(item.request, item);
    case "error":
      return (
        <InfoCard icon={IconAlertTriangle} hasFailed>
          {item.message}
        </InfoCard>
      );
  }
});

// ── Tools ──

const TOOL_ICONS: Partial<Record<ToolCategory, typeof IconSearch>> = {
  search: IconSearch,
  read: IconEye,
  outline: IconList,
  inspect: IconFileSearch,
  list: IconFolder,
  web: IconSearch,
};

/** Without this, a search that failed looks like one that found nothing. */
const withEnd = (summary: string, status?: ItemStatus): string => {
  const { word } = endOf(status);
  return word ? `${summary} — ${word}` : summary;
};

interface ToolsProps {
  item: ToolCalls;
  machine?: string;
}

const ToolsCard = ({ item: { calls }, machine }: ToolsProps) => (
  <InfoCard icon={TOOL_ICONS[calls[0].category]}>
    <MarkdownContent
      text={calls
        .map(({ summary, status }) => withEnd(summary, status))
        .join("\n")}
      machine={machine}
    />
  </InfoCard>
);

// ── Changed files ──

const FILE_ICONS: Partial<Record<FileOperation, typeof IconFile>> = {
  create: IconFile,
  edit: IconPencil,
};

export function FileChangeCard({ item }: { item: FileChangeItem }) {
  const { description, operation, path: place = "", diff = [], status } = item;
  const [isOpen, setOpen] = useState(false);
  const { color = "", ...end } = endOf(status);
  const path = place.startsWith("file:") ? pathFromUri(place) : place;
  const name = lastPathSegment(path);
  const linesOf = (wanted: DiffLine["type"]) =>
    diff.filter(({ type }) => type === wanted).length;

  return (
    <StepCard className={`code-card ${color}`}>
      <StepToggle
        icon={(operation && FILE_ICONS[operation]) ?? IconFileText}
        end={end}
        opens={diff.length > 0 ? "diff" : undefined}
        isOpen={isOpen}
        onToggle={setOpen}
      >
        <span className="diff-stat">
          <span className="diff-stat-add">+{linesOf("add")}</span>
          <span className="diff-stat-del">-{linesOf("remove")}</span>
        </span>
        {name && <code className="step-card-file">{name}</code>}
        <span className="step-card-desc">{description}</span>
      </StepToggle>
      {isOpen && (
        <div className="step-card-diff">
          {path && <div className="diff-file-header">{path}</div>}
          <Diff lines={diff} />
        </div>
      )}
    </StepCard>
  );
}

const DIFF_LINES: Record<
  DiffLine["type"],
  { prefix: string; className: string }
> = {
  context: { prefix: " ", className: "" },
  add: { prefix: "+", className: "diff-add" },
  remove: { prefix: "-", className: "diff-del" },
  hunk: { prefix: "@@", className: "diff-hunk" },
};

const Diff = ({ lines }: { lines: DiffLine[] }) => (
  <pre className="diff-content">
    {lines.map(({ type, text }, i) => {
      const { prefix, className } = DIFF_LINES[type];
      return (
        <div key={i} className={`diff-line ${className}`}>
          <span className="diff-prefix">{prefix}</span>
          <span className="diff-text">{text}</span>
        </div>
      );
    })}
  </pre>
);

// ── Subagents ──

export function SubagentCard({ item }: { item: SubagentItem }) {
  const { action, title, description, agents, status } = item;
  const [isOpen, setOpen] = useState(false);
  const hasChildren = agents.some((agent) => agent.id || agent.status);
  const { color = "", ...end } = endOfSubagent(status);
  // A successful spawn is not evidence that the child finished.
  if (hasChildren && status === "done") end.word = "Call finished";
  const hasDetails = agents.some(({ details }) => details.length > 0);

  return (
    <StepCard className={`subagent-card ${color}`}>
      <StepToggle
        icon={IconUsers}
        end={end}
        opens={hasDetails ? "subagent details" : undefined}
        isOpen={isOpen}
        onToggle={setOpen}
      >
        <span className="subagent-role">{title}</span>
        <span className="subagent-type-badge">{action}</span>
        {description && <span className="step-card-desc">{description}</span>}
      </StepToggle>
      <div className="subagent-list">
        {agents.map(
          (
            { id, role, typeName, model, status: childStatus, details },
            index,
          ) => (
            <div key={index} className="subagent-entry">
              <div className="subagent-entry-header">
                <span className="subagent-entry-role">{role}</span>
                <span className="subagent-type-badge">{typeName}</span>
                {model && <span className="subagent-model">{model}</span>}
                {(id || childStatus) && (
                  <span className="subagent-status" title={id}>
                    {endOfSubagent(childStatus).word ?? "Unknown"}
                  </span>
                )}
              </div>
              {isOpen && details.length > 0 && (
                <div className="subagent-details">
                  {details.map(({ label, text }, place) => (
                    <div key={place} className="subagent-detail">
                      <div className="subagent-prompt-label">{label}:</div>
                      <pre className="subagent-prompt-text">{text}</pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ),
        )}
      </div>
    </StepCard>
  );
}
