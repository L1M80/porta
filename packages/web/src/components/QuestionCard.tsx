import { useState, type ReactNode } from "react";
import type {
  ApprovalAnswer,
  ApprovalQuestion,
  ApprovalRequest,
} from "../contract";
import type { RespondHandler } from "../hooks/useApprovalResponse";
import type { StepEnd } from "../transforms/stepEnd";
import { IconMessageCircle } from "./Icons";
import { StepCard, StepLine } from "./StepCard";

interface Props {
  request: ApprovalRequest;
  end: StepEnd;
  canAnswer: boolean;
  onRespond: RespondHandler;
  /** What else there is to say about the request. */
  children: ReactNode;
}

/** Questions of an agent, to choose from its answers, or to write one. */
export function QuestionCard({
  request: { title, questions = [], options },
  end,
  canAnswer,
  onRespond,
  children,
}: Props) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draftOf = ({ id, answer = NO_ANSWER }: ApprovalQuestion) =>
    drafts[id] ?? answer;
  const answers = questions.map((question) =>
    toAnswer(question, draftOf(question)),
  );
  const isComplete = answers.every(
    ({ optionIds, text }) => optionIds.length > 0 || !!text,
  );

  return (
    <StepCard className={`ask-question-card ${end.color ?? ""}`}>
      <StepLine icon={IconMessageCircle} end={end}>
        <span className="step-card-desc">{title}</span>
      </StepLine>
      <div className="ask-question-body">
        {questions.map((question) => (
          <Question
            key={question.id}
            question={question}
            draft={draftOf(question)}
            disabled={!canAnswer}
            onChange={(draft) =>
              setDrafts((known) => ({ ...known, [question.id]: draft }))
            }
          />
        ))}
      </div>
      {children}
      {canAnswer && (
        <div className="step-card-actions ask-question-actions">
          {options.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className="approve-btn ask-question-btn skip"
              onClick={() => void onRespond({ optionId: id })}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className="approve-btn ask-question-btn submit"
            disabled={!isComplete}
            onClick={() => void onRespond({ answers })}
          >
            Submit
          </button>
        </div>
      )}
    </StepCard>
  );
}

type Draft = Omit<ApprovalAnswer, "questionId">;

const NO_ANSWER: Draft = { optionIds: [] };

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
  const text = takesText(question, draft) && draft.text?.trim();
  return {
    questionId: question.id,
    optionIds: draft.optionIds,
    ...(text ? { text } : {}),
  };
}

interface QuestionProps {
  question: ApprovalQuestion;
  draft: Draft;
  disabled: boolean;
  onChange: (draft: Draft) => void;
}

function Question({ question, draft, disabled, onChange }: QuestionProps) {
  const { text, options, allowsText } = question;
  const { optionIds } = draft;
  const isEitherOr = allowsText && options.length > 0;
  // Once a choice has been made, an empty field would look like a question.
  const isUnused = isEitherOr && disabled && !draft.text;
  return (
    <div className="ask-question">
      {text && <div className="ask-question-text">{text}</div>}
      {options.length > 0 && (
        <div className="ask-question-options">
          {options.map(({ id, label, description }, index) => {
            const isChosen = optionIds.includes(id);
            return (
              <button
                key={id}
                type="button"
                className={`ask-question-option ${isChosen ? "active" : ""}`}
                aria-pressed={isChosen}
                disabled={disabled}
                onClick={() =>
                  onChange({
                    ...draft,
                    optionIds: toggleOption(question, optionIds, id),
                  })
                }
              >
                <span className="ask-question-option-index">{index + 1}</span>
                <span className="ask-question-option-text">
                  {label}
                  {description && <span className="hint">{description}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {takesText(question, draft) && !isUnused && (
        <textarea
          className="ask-question-write-in"
          aria-label="Custom answer"
          placeholder={isEitherOr ? "Or write your own answer" : undefined}
          value={draft.text ?? ""}
          disabled={disabled}
          onChange={({ target }) => onChange({ ...draft, text: target.value })}
          rows={2}
        />
      )}
    </div>
  );
}
