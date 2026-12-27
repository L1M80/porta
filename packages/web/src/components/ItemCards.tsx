/** What an agent does. It looks the same in a chat and in a thread. */

import { memo } from "react";
import type {
  AgentMessageItem,
  ApprovalRequest,
  ApprovalResponse,
  CommandItem,
  DiffLine,
  FileChangeItem,
  FileOperation,
  SubagentItem,
  ToolCategory,
} from "../contract";
import { pathFromUri } from "../transforms/projectFolders";
import { wordOf } from "../transforms/stepWord";
import type { CardItem, ToolCalls } from "../types";
import { lastPathSegment } from "../utils/workspaceNames";
import { ApprovalCard } from "./ApprovalCard";
import {
  IconEye,
  IconFile,
  IconFileSearch,
  IconFileText,
  IconFolder,
  IconList,
  IconPencil,
  IconSearch,
  IconTerminal,
  IconUsers,
} from "./Icons";
import { MarkdownContent } from "./MarkdownContent";
import { Outcome } from "./Outcome";
import { StepCard, StepLine } from "./StepCard";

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
  const ask = (request: ApprovalRequest, status: CommandItem["status"]) => (
    <ApprovalCard
      request={request}
      status={status}
      machine={machine}
      onRespond={onRespond && ((response) => onRespond(request.id, response))}
    />
  );
  switch (item.kind) {
    case "agent_message":
      return <ReasoningCard item={item} machine={machine} />;
    case "tools":
      return <ToolsCard item={item} machine={machine} />;
    case "command":
      return item.status === "waiting" && item.approval ? (
        ask(item.approval, item.status)
      ) : (
        <CommandCard item={item} />
      );
    case "file_change":
      return <FileChangeCard item={item} />;
    case "subagent":
      return <SubagentCard item={item} />;
    case "approval":
      return ask(item.request, item.status);
    case "error":
      return <Outcome hasFailed text={item.message} />;
  }
});

// ── Reasoning and plans ──

/** The beginning of a text, without the signs of its headings and the like. */
const previewOf = (markdown: string): string =>
  markdown.slice(0, 200).replace(/^#+ |\*\*|`/gm, "");

interface ReasoningProps {
  item: AgentMessageItem;
  machine?: string;
  /** The agent follows this plan right now. */
  isLive?: boolean;
}

export function ReasoningCard({ item, machine, isLive }: ReasoningProps) {
  const { reasoning = "", reasoningDuration = "", plan } = item;
  const [, seconds] = /([\d.]+)s/.exec(reasoningDuration) ?? [];
  const duration = seconds && { text: `${Number(seconds).toFixed(1)}s` };
  return (
    <StepCard
      icon={IconList}
      word={isLive ? { text: "Live", tone: "live" } : duration || undefined}
      copy={reasoning}
      opens={isLive}
      details={
        <div className="step-reading message-body">
          <MarkdownContent text={reasoning} machine={machine} />
        </div>
      }
    >
      <strong>{plan ? "Implementation plan" : "Thoughts"}</strong>{" "}
      <span className="step-preview">{previewOf(reasoning)}</span>
    </StepCard>
  );
}

// ── Tools ──

const TOOL_ICONS: Record<ToolCategory, typeof IconSearch> = {
  search: IconSearch,
  read: IconEye,
  outline: IconList,
  inspect: IconFileSearch,
  list: IconFolder,
  web: IconSearch,
  other: IconTerminal,
};

interface ToolsProps {
  item: ToolCalls;
  machine?: string;
}

const ToolsCard = ({ item: { calls }, machine }: ToolsProps) => (
  <div className="chat-block step-card tools">
    {calls.map((call, index) => (
      <div key={index} className="step-line">
        <StepLine icon={TOOL_ICONS[call.category]} word={wordOf(call)}>
          <MarkdownContent text={call.summary} machine={machine} />
        </StepLine>
      </div>
    ))}
  </div>
);

// ── Commands ──

/** More than one line shows, so there is something to open. */
const isLong = (command: string): boolean =>
  command.length > 100 || command.includes("\n");

export function CommandCard({ item }: { item: CommandItem }) {
  const { command, cwd, output } = item;
  return (
    <StepCard
      icon={IconTerminal}
      word={wordOf(item)}
      copy={output ? `$ ${command}\n${output}` : `$ ${command}`}
      details={
        (cwd || output || isLong(command)) && (
          <>
            {cwd && <div className="step-path">{cwd}</div>}
            {output && <pre className="step-output">{output}</pre>}
          </>
        )
      }
    >
      <code>{command}</code>
    </StepCard>
  );
}

// ── Changed files ──

const FILE_ICONS: Partial<Record<FileOperation, typeof IconFile>> = {
  create: IconFile,
  edit: IconPencil,
};

export function FileChangeCard({ item }: { item: FileChangeItem }) {
  const { description, operation, path: place = "", diff = [] } = item;
  const path = place.startsWith("file:") ? pathFromUri(place) : place;
  const name = lastPathSegment(path);
  const linesOf = (wanted: DiffLine["type"]) =>
    diff.filter(({ type }) => type === wanted).length;

  return (
    <StepCard
      icon={(operation && FILE_ICONS[operation]) ?? IconFileText}
      word={wordOf(item)}
      details={
        (diff.length > 0 || path !== name) && (
          <>
            <div className="step-path">{path}</div>
            <Diff lines={diff} />
          </>
        )
      }
    >
      {name && <code>{name}</code>}{" "}
      {diff.length > 0 && (
        <span className="diff-size">
          <span className="diff-add">+{linesOf("add")}</span>{" "}
          <span className="diff-del">−{linesOf("remove")}</span>
        </span>
      )}{" "}
      {description}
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
  const { title, description, agents, action } = item;
  // The title often names the only one.
  const others = agents
    .map(({ role }) => role)
    .filter((role) => !title.toLowerCase().includes(role.toLowerCase()));
  const hasMore =
    agents.length > 1 ||
    agents.some(({ model, details }) => model || details.length > 0);

  return (
    <StepCard
      icon={IconUsers}
      word={wordOf(item)}
      details={
        hasMore &&
        agents.map(({ role, typeName, model, details }, index) => (
          <div key={index} className="subagent">
            <strong>{role}</strong>{" "}
            {/* For the other actions, it only repeats what was done. */}
            {action === "invoke" && (
              <span className="hint">{typeName}</span>
            )}{" "}
            {model && <span className="hint">{model}</span>}
            {details.map(({ label, text }, place) => (
              <div key={place}>
                <div className="hint">{label}</div>
                <pre>{text}</pre>
              </div>
            ))}
          </div>
        ))
      }
    >
      <strong>{title}</strong> {description ?? others.join(", ")}
    </StepCard>
  );
}
