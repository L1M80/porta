import type { ApprovalOption, ApprovalRequest, CommandItem } from "../contract";
import {
  useApprovalResponse,
  type RespondHandler,
} from "../hooks/useApprovalResponse";
import { endOf } from "../transforms/stepEnd";
import { CommandCard } from "./CommandCard";
import { IconLock } from "./Icons";
import { QuestionCard } from "./QuestionCard";
import { StepCard, StepLine } from "./StepCard";

/** The title of a request that is about nothing but the command itself. */
const RUN_COMMAND = "Run this command?";

/** `status` says how far the step is. It takes an answer only while it waits. */
interface Props extends Pick<CommandItem, "status" | "output"> {
  request: ApprovalRequest;
  /** Leave it out where nobody can answer. */
  onRespond?: RespondHandler;
}

/** What an agent asks the human, whatever it is about. */
export function ApprovalCard(props: Props) {
  // One card can get a second request, which starts out unanswered.
  return <Request key={props.request.id} {...props} />;
}

function Request({ request, status, output, onRespond }: Props) {
  const { hasResponded, error, respond } = useApprovalResponse(onRespond);
  const { kind, title, subject = "", isDirectory, cwd, options } = request;
  const isWaiting = status === "waiting";
  const canAnswer =
    isWaiting && !hasResponded && !!onRespond && options.length > 0;

  const notes = (
    <>
      <Reason text={request.detail} />
      {isWaiting && error && (
        <div className="step-card-cwd whole" role="alert">
          {error}
        </div>
      )}
      {isWaiting && !hasResponded && !canAnswer && (
        <div className="step-card-cwd whole">
          Answer this in the agent's own app.
        </div>
      )}
    </>
  );
  /** Takes the classes for the option that denies, and for the one to suggest. */
  const buttons = (deny: string, suggested: string) => {
    const lastAllow = options.filter(({ intent }) => intent === "allow").at(-1);
    const lookOf = (option: ApprovalOption) => {
      if (option.intent === "deny") return deny;
      return option === lastAllow
        ? suggested
        : "file-permission-btn allow-once";
    };
    return options.map((option) => (
      <button
        key={option.id}
        type="button"
        className={`approve-btn ${lookOf(option)}`}
        onClick={() => void respond({ optionId: option.id })}
      >
        {option.label}
      </button>
    ));
  };

  if (kind === "command") {
    return (
      <CommandCard command={subject} cwd={cwd} output={output} status={status}>
        {notes}
        {canAnswer && (
          <div className="step-card-actions command-action-bar">
            <span className="command-waiting-label">
              <span className="waiting-dot" />
              {title === RUN_COMMAND ? "Waiting for approval" : title}
            </span>
            <div className="command-action-buttons">
              {buttons(
                "command-action-btn reject",
                "command-action-btn approve",
              )}
            </div>
          </div>
        )}
      </CommandCard>
    );
  }

  const end = isWaiting ? { color: "cmd-wait" as const } : endOf(status);
  const answered = hasResponded ? { color: "cmd-ok" as const } : end;
  if (kind === "question") {
    return (
      <QuestionCard
        request={request}
        end={answered}
        canAnswer={canAnswer}
        onRespond={respond}
      >
        {notes}
      </QuestionCard>
    );
  }
  const { color = "" } = kind === "file_access" ? answered : end;
  return (
    <StepCard className={`file-permission-card permission-card ${color}`}>
      <StepLine icon={IconLock} end={end}>
        <span className="step-card-desc">
          {title} {subject && <code className="step-card-file">{subject}</code>}
          {isDirectory && " (directory)"}
        </span>
      </StepLine>
      {cwd && <div className="step-card-cwd">{cwd}</div>}
      {notes}
      {canAnswer && (
        <div className="step-card-actions file-permission-actions">
          {buttons(
            "file-permission-btn deny",
            "file-permission-btn allow-conversation",
          )}
        </div>
      )}
    </StepCard>
  );
}

/** Why the agent asks. More than a line can be a diff, a plan or JSON. */
function Reason({ text }: { text?: string }) {
  if (!text) return null;
  return text.includes("\n") ? (
    <pre className="step-card-output">{text}</pre>
  ) : (
    <div className="step-card-cwd whole">{text}</div>
  );
}
