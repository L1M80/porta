import { useState } from "react";
import { IconLock, IconMessageCircle } from "./Icons";
import {
  useApprovalResponse,
  type RespondHandler,
} from "../hooks/useApprovalResponse";
import type {
  ApprovalAnswer,
  ApprovalOption,
  ApprovalQuestion,
  ApprovalRequest,
} from "../contract";

interface ApprovalCardProps {
  request: ApprovalRequest;
  waiting: boolean;
  onRespond: RespondHandler;
}

export function ApprovalCard(props: ApprovalCardProps) {
  // One card can get a second request, which starts out unanswered.
  const key = props.request.id;
  return props.request.kind === "question" ? (
    <QuestionCard key={key} {...props} />
  ) : (
    <PermissionCard key={key} {...props} />
  );
}

// ── Permission: choose one of the options ──

function PermissionCard({ request, waiting, onRespond }: ApprovalCardProps) {
  const { responded, error, respond } = useApprovalResponse(onRespond);
  const { title, subject, detail, cwd, options } = request;
  const statusClass =
    request.kind === "file_access" && responded
      ? "cmd-ok"
      : waiting
        ? "cmd-wait"
        : "";

  const lastAllow = options.filter(({ intent }) => intent === "allow").at(-1);
  const optionClass = (option: ApprovalOption) => {
    if (option.intent === "deny") return "deny";
    return option === lastAllow ? "allow-conversation" : "allow-once";
  };

  return (
    <div
      className={`chat-block step-card file-permission-card permission-card ${statusClass}`}
    >
      <div className="step-card-header">
        <span className="step-card-icon">
          <IconLock size={12} />
        </span>
        <span className="step-card-desc">
          {title} {subject && <code className="step-card-file">{subject}</code>}
        </span>
      </div>
      {cwd && <div className="step-card-cwd">{cwd}</div>}
      {detail &&
        // More than a short reason, such as a diff, a plan or JSON
        (detail.includes("\n") ? (
          <pre className="step-card-output">{detail}</pre>
        ) : (
          <div className="step-card-cwd">{detail}</div>
        ))}
      {waiting && error && (
        <div className="step-card-cwd" role="alert">
          {error}
        </div>
      )}
      {waiting && !responded && options.length > 0 && (
        <div className="step-card-actions file-permission-actions">
          {options.map((option) => (
            <button
              key={option.id}
              className={`approve-btn file-permission-btn ${optionClass(option)}`}
              onClick={() => void respond({ optionId: option.id })}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Question: choose, write or skip ──

interface Draft {
  optionIds: string[];
  text: string;
}

const EMPTY_DRAFT: Draft = { optionIds: [], text: "" };

function takesText(question: ApprovalQuestion, { optionIds }: Draft): boolean {
  return (
    question.allowsText ||
    question.options.length === 0 ||
    question.options.some(
      ({ id, allowsText }) => allowsText && optionIds.includes(id),
    )
  );
}

function toggleOption(
  { multiSelect, allowsText }: ApprovalQuestion,
  selected: string[],
  id: string,
): string[] {
  const others = multiSelect ? selected.filter((other) => other !== id) : [];
  // Where text alone is an answer, a choice can be taken back.
  const canClear = multiSelect || allowsText;
  return canClear && selected.includes(id) ? others : [...others, id];
}

function toAnswer(question: ApprovalQuestion, draft: Draft): ApprovalAnswer {
  const text = takesText(question, draft) ? draft.text.trim() : "";
  return {
    questionId: question.id,
    optionIds: draft.optionIds,
    ...(text ? { text } : {}),
  };
}

function QuestionCard({ request, waiting, onRespond }: ApprovalCardProps) {
  const { responded, error, respond } = useApprovalResponse(onRespond);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const { title, detail, options, questions = [] } = request;
  const canRespond = waiting && !responded && options.length > 0;

  const draftOf = ({ id }: ApprovalQuestion) => drafts[id] ?? EMPTY_DRAFT;
  const answers = questions.map((question) =>
    toAnswer(question, draftOf(question)),
  );
  const complete = answers.every(
    ({ optionIds, text }) => optionIds.length > 0 || !!text,
  );

  return (
    <div
      className={`chat-block step-card ask-question-card ${responded ? "cmd-ok" : waiting ? "cmd-wait" : ""}`}
    >
      <div className="step-card-header ask-question-header">
        <span className="step-card-icon">
          <IconMessageCircle size={12} />
        </span>
        <span className="step-card-desc">{title}</span>
      </div>
      <div className="ask-question-body">
        {questions.map((question) => {
          const draft = draftOf(question);
          const updateDraft = (change: Partial<Draft>) =>
            setDrafts((previous) => ({
              ...previous,
              [question.id]: { ...draft, ...change },
            }));

          return (
            <div className="ask-question" key={question.id}>
              {question.text && (
                <div className="ask-question-text">{question.text}</div>
              )}
              {question.options.length > 0 && (
                <div className="ask-question-options">
                  {question.options.map(({ id, label, description }, index) => (
                    <button
                      key={id}
                      type="button"
                      className={`ask-question-option ${draft.optionIds.includes(id) ? "active" : ""}`}
                      disabled={!canRespond}
                      onClick={() =>
                        updateDraft({
                          optionIds: toggleOption(
                            question,
                            draft.optionIds,
                            id,
                          ),
                        })
                      }
                    >
                      <span className="ask-question-option-index">
                        {index + 1}
                      </span>
                      <span className="ask-question-option-text">
                        {label}
                        {description && (
                          <span className="ask-question-option-description">
                            {description}
                          </span>
                        )}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {takesText(question, draft) && (
                <textarea
                  className="ask-question-write-in"
                  aria-label="Custom answer"
                  placeholder={
                    question.options.length > 0 && question.allowsText
                      ? "Or write your own answer"
                      : undefined
                  }
                  value={draft.text}
                  disabled={!canRespond}
                  onChange={(event) =>
                    updateDraft({ text: event.target.value })
                  }
                  rows={2}
                />
              )}
            </div>
          );
        })}
        {detail && <div className="ask-question-text">{detail}</div>}
      </div>
      {waiting && error && (
        <div className="step-card-cwd" role="alert">
          {error}
        </div>
      )}
      {canRespond && (
        <div className="step-card-actions ask-question-actions">
          {options.map(({ id, label }) => (
            <button
              key={id}
              className="approve-btn ask-question-btn skip"
              type="button"
              onClick={() => void respond({ optionId: id })}
            >
              {label}
            </button>
          ))}
          <button
            className="approve-btn ask-question-btn submit"
            type="button"
            disabled={!complete}
            onClick={() => void respond({ answers })}
          >
            Submit
          </button>
        </div>
      )}
    </div>
  );
}
