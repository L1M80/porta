import { useState } from "react";
import type {
  ApprovalAnswer,
  ApprovalOption,
  ApprovalQuestion,
  ApprovalRequest,
  ItemStatus,
} from "../contract";
import {
  useApprovalResponse,
  type RespondHandler,
} from "../hooks/useApprovalResponse";
import { wordOf } from "../transforms/stepWord";
import { IconCheck, IconLock, IconMessageCircle } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";
import { StepLine } from "./StepCard";
import { Problem } from "./ui/Problem";

interface Props {
  request: ApprovalRequest;
  /** How far the step is that asks. It takes an answer only while it waits. */
  status?: ItemStatus;
  /** Name of the agent's machine, unless it is the one of the server. */
  machine?: string;
  /** Leave it out where nobody can answer. */
  onRespond?: RespondHandler;
}

/** What an agent asks the human, whatever it is about. */
export function ApprovalCard(props: Props) {
  // One card can get a second request, which starts out unanswered.
  return <Request key={props.request.id} {...props} />;
}

function Request({ request, status, machine, onRespond }: Props) {
  const { said, error, respond } = useApprovalResponse(request.id, onRespond);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const { title, subject, cwd, detail, options, questions = [] } = request;
  const isQuestion = request.kind === "question";
  const isWaiting = status === "waiting";
  const canAnswer = isWaiting && !said && !!onRespond && options.length > 0;
  const word = wordOf({ kind: "approval", request, status });

  const lastAllow = options.filter(({ intent }) => intent === "allow").at(-1);
  const lookOf = (option: ApprovalOption) => {
    if (option.intent === "deny") return "danger";
    return option === lastAllow ? "primary" : "";
  };
  const draftOf = ({ id }: ApprovalQuestion) => drafts[id] ?? EMPTY_DRAFT;
  const answers = questions.map((question) =>
    toAnswer(question, draftOf(question)),
  );
  const isComplete = answers.every(
    ({ optionIds, text }) => optionIds.length > 0 || !!text,
  );

  return (
    <div
      className={`chat-block step-card request ${isWaiting ? "waiting" : (word?.tone ?? "")}`}
      role="group"
      aria-label={title}
    >
      <div className="step-line">
        <StepLine icon={isQuestion ? IconMessageCircle : IconLock} word={word}>
          {title}
        </StepLine>
      </div>
      <div className="request-body">
        {subject && <code className="request-subject">{subject}</code>}
        {cwd && <div className="step-path">{cwd}</div>}
        {questions.map((question) => (
          <Question
            key={question.id}
            question={question}
            machine={machine}
            draft={draftOf(question)}
            disabled={!canAnswer}
            onChange={(draft) =>
              setDrafts((known) => ({ ...known, [question.id]: draft }))
            }
          />
        ))}
        {detail &&
          // More than a short reason, such as a diff, a plan or JSON
          (detail.includes("\n") ? (
            <pre className="step-output">{detail}</pre>
          ) : (
            <div>{detail}</div>
          ))}
        {isWaiting && error && <Problem>{error}</Problem>}
      </div>
      {isWaiting && (
        <div className="request-bar">
          {!canAnswer && (
            <span>{said ?? "Answer this in the agent's own app."}</span>
          )}
          {canAnswer &&
            options.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`btn ${lookOf(option)}`}
                onClick={() =>
                  void respond(
                    { optionId: option.id },
                    `You chose “${option.label}”.`,
                  )
                }
              >
                {option.label}
              </button>
            ))}
          {canAnswer && isQuestion && (
            <button
              type="button"
              className="btn primary"
              disabled={!isComplete}
              onClick={() => void respond({ answers }, "You answered.")}
            >
              Submit
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Questions: choose, or write ──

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

interface QuestionProps {
  question: ApprovalQuestion;
  machine?: string;
  draft: Draft;
  disabled: boolean;
  onChange: (draft: Draft) => void;
}

function Question({
  question,
  machine,
  draft,
  disabled,
  onChange,
}: QuestionProps) {
  const { text, options, allowsText } = question;
  const { optionIds } = draft;
  return (
    <div className="question">
      {text && (
        <div className="message-body">
          <MarkdownContent text={text} machine={machine} />
        </div>
      )}
      {options.map(({ id, label, description }, index) => {
        const isChosen = optionIds.includes(id);
        return (
          <button
            key={id}
            type="button"
            className="question-option"
            aria-pressed={isChosen}
            disabled={disabled}
            onClick={() =>
              onChange({
                ...draft,
                optionIds: toggleOption(question, optionIds, id),
              })
            }
          >
            <span className="question-mark" aria-hidden="true">
              {isChosen ? <IconCheck size={13} /> : index + 1}
            </span>
            <span>
              {label}
              {description && <span className="hint">{description}</span>}
            </span>
          </button>
        );
      })}
      {/* An empty field would look as if the agent still waits for a text. */}
      {takesText(question, draft) && (!disabled || draft.text) && (
        <textarea
          className="question-text"
          aria-label="Custom answer"
          placeholder={
            options.length > 0 && allowsText
              ? "Or write your own answer"
              : undefined
          }
          value={draft.text}
          disabled={disabled}
          onChange={({ target }) => onChange({ ...draft, text: target.value })}
          rows={2}
        />
      )}
    </div>
  );
}
