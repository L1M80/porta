import { useState } from "react";
import {
  IconCopy,
  IconCheck,
  IconTerminal,
  IconPencil,
  IconFile,
  IconFileText,
  IconUsers,
} from "./Icons";
import {
  useApprovalResponse,
  type RespondHandler,
} from "../hooks/useApprovalResponse";
import type {
  ApprovalOption,
  CommandItem,
  DiffLine,
  FileChangeItem,
  FileOperation,
  ItemStatus,
  SubagentItem,
} from "../contract";

/** Inline copy button for item cards */
function CopyBtn({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="msg-action-btn step-copy-btn"
      title="Copy"
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
    </button>
  );
}

// ── Command Card ──

interface CommandCardProps {
  item: CommandItem;
  /** Leave this out when the command cannot be approved from here. */
  onRespond?: RespondHandler;
}

export function CommandCard({ item, onRespond }: CommandCardProps) {
  const [expanded, setExpanded] = useState(false);
  const { command, cwd, output, exitCode, approval } = item;
  const waiting = item.status === "waiting";

  const statusClass = waiting
    ? "cmd-wait"
    : exitCode === undefined
      ? ""
      : exitCode === 0
        ? "cmd-ok"
        : "cmd-fail";

  return (
    <div className={`chat-block step-card command-card ${statusClass}`}>
      <button
        className="step-card-header"
        onClick={() => output && setExpanded((v) => !v)}
        title={output ? "Toggle output" : undefined}
      >
        <span className="step-card-icon">
          <IconTerminal size={12} />
        </span>
        <code className="step-card-command">{command}</code>
        {output && (
          <span className={`step-card-chevron ${expanded ? "open" : ""}`}>
            ▾
          </span>
        )}
      </button>
      {cwd && <div className="step-card-cwd">{cwd}</div>}
      {waiting && approval && onRespond && (
        <CommandApproval
          key={approval.id}
          options={approval.options}
          onRespond={onRespond}
        />
      )}
      {expanded && output && <pre className="step-card-output">{output}</pre>}
      <CopyBtn text={output ? `$ ${command}\n${output}` : `$ ${command}`} />
    </div>
  );
}

function CommandApproval({
  options,
  onRespond,
}: {
  options: ApprovalOption[];
  onRespond: RespondHandler;
}) {
  const { responded, error, respond } = useApprovalResponse(onRespond);
  if (responded) return null;

  return (
    <>
      {error && (
        <div className="step-card-cwd" role="alert">
          {error}
        </div>
      )}
      <div className="step-card-actions command-action-bar">
        <span className="command-waiting-label">
          <span className="waiting-dot" />
          Waiting for approval
        </span>
        <div className="command-action-buttons">
          {options.map(({ id, intent, label }) => (
            <button
              key={id}
              className={`approve-btn command-action-btn ${intent === "allow" ? "approve" : "reject"}`}
              onClick={() => void respond({ optionId: id })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

// ── File Change Card ──

const DIFF_LINES: Record<
  DiffLine["type"],
  { prefix: string; className: string }
> = {
  context: { prefix: " ", className: "" },
  add: { prefix: "+", className: "diff-add" },
  remove: { prefix: "-", className: "diff-del" },
  hunk: { prefix: "@@", className: "diff-hunk" },
};

function FileChangeIcon({ operation }: { operation?: FileOperation }) {
  if (operation === "create") return <IconFile size={12} />;
  if (operation === "edit") return <IconPencil size={12} />;
  return <IconFileText size={12} />;
}

export function FileChangeCard({ item }: { item: FileChangeItem }) {
  const [expanded, setExpanded] = useState(false);
  const { description, operation, diff = [] } = item;
  const path = item.path?.replace(/^file:\/\//, "") ?? "";
  const fileName = path.split(/[\\/]/).at(-1);
  const hasDiff = diff.length > 0;

  const additions = diff.filter(({ type }) => type === "add").length;
  const deletions = diff.filter(({ type }) => type === "remove").length;

  return (
    <div className="chat-block step-card code-card">
      <button
        className="step-card-header"
        onClick={() => hasDiff && setExpanded((v) => !v)}
        title={hasDiff ? "Toggle diff" : undefined}
      >
        <span className="step-card-icon">
          <FileChangeIcon operation={operation} />
        </span>
        <span className="diff-stat">
          <span className="diff-stat-add">+{additions}</span>
          <span className="diff-stat-del">-{deletions}</span>
        </span>
        {fileName && <code className="step-card-file">{fileName}</code>}
        <span className="step-card-desc">{description}</span>
        {hasDiff && (
          <span className={`step-card-chevron ${expanded ? "open" : ""}`}>
            ▾
          </span>
        )}
      </button>
      {expanded && hasDiff && (
        <div className="step-card-diff">
          {path && <div className="diff-file-header">{path}</div>}
          <pre className="diff-content">
            {diff.map((line, i) => {
              const { prefix, className } = DIFF_LINES[line.type];
              return (
                <div key={i} className={`diff-line ${className}`}>
                  <span className="diff-prefix">{prefix}</span>
                  <span className="diff-text">{line.text}</span>
                </div>
              );
            })}
          </pre>
        </div>
      )}
    </div>
  );
}

// ── Subagent Card ──

const SUBAGENT_STATUS: Record<
  ItemStatus,
  { label: string; className: string }
> = {
  queued: { label: "Queued", className: "cmd-wait" },
  pending: { label: "Pending", className: "cmd-wait" },
  generating: { label: "Generating", className: "cmd-wait" },
  running: { label: "Running", className: "cmd-wait" },
  waiting: { label: "Waiting", className: "cmd-wait" },
  done: { label: "Done", className: "cmd-ok" },
  failed: { label: "Failed", className: "cmd-fail" },
  canceled: { label: "Canceled", className: "cmd-fail" },
  interrupted: { label: "Interrupted", className: "cmd-fail" },
  invalid: { label: "Invalid", className: "cmd-fail" },
};

export function SubagentCard({ item }: { item: SubagentItem }) {
  const [expanded, setExpanded] = useState(false);
  const hasDetails = item.agents.some(({ details }) => details.length > 0);
  const status = item.status && SUBAGENT_STATUS[item.status];

  return (
    <div
      className={`chat-block step-card subagent-card ${status?.className ?? ""}`}
    >
      <button
        type="button"
        className="step-card-header"
        onClick={() => hasDetails && setExpanded((value) => !value)}
        title={hasDetails ? "Toggle subagent details" : undefined}
        aria-expanded={hasDetails ? expanded : undefined}
      >
        <span className="step-card-icon">
          <IconUsers size={12} />
        </span>
        <span className="subagent-role">{item.title}</span>
        <span className="subagent-type-badge">{item.action}</span>
        {item.description && (
          <span className="step-card-desc">{item.description}</span>
        )}
        {status && <span className="subagent-status">{status.label}</span>}
        {hasDetails && (
          <span className={`step-card-chevron ${expanded ? "open" : ""}`}>
            ▾
          </span>
        )}
      </button>
      <div className="subagent-list">
        {item.agents.map(({ role, typeName, model, details }, agentIndex) => (
          <div
            className="subagent-entry"
            key={`${role}-${typeName}-${agentIndex}`}
          >
            <div className="subagent-entry-header">
              <span className="subagent-entry-role">{role}</span>
              <span className="subagent-type-badge">{typeName}</span>
              {model && <span className="subagent-model">{model}</span>}
            </div>
            {expanded && details.length > 0 && (
              <div className="subagent-details">
                {details.map(({ label, text }, detailIndex) => (
                  <div
                    className="subagent-detail"
                    key={`${label}-${detailIndex}`}
                  >
                    <div className="subagent-prompt-label">{label}:</div>
                    <pre className="subagent-prompt-text">{text}</pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
