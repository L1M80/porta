import { useState, type ComponentProps, type FormEvent } from "react";
import { MIN_CONFIDENCE } from "../../../../proxy/src/hub/listeners.js";
import type { DiscussionSettings } from "../../contract";
import { joinNames } from "../../utils/agents";
import { Choice, TextField } from "../ui/Field";

const DEFAULT_TURNS = 6;

interface Props {
  /** What to begin with. */
  settings?: DiscussionSettings;
  /** What the main button does, for example "Start". */
  action: string;
  busy: boolean;
  /** Agents that Porta cannot tell to ask before they change something. */
  withoutLevels: string[];
  /** Agents that review their own actions in this discussion. */
  autoReviewers: string[];
  /** Antigravity is there. It does not report its tokens. */
  hasAntigravity: boolean;
  onSubmit: (settings: DiscussionSettings) => void;
  onCancel: () => void;
}

/** What the human sets for agents that talk to each other. */
export function DiscussionForm({
  settings,
  action,
  busy,
  withoutLevels,
  autoReviewers,
  hasAntigravity,
  onSubmit,
  onCancel,
}: Props) {
  const {
    open: isOpen = false,
    maxTurns = DEFAULT_TURNS,
    tokenBudget = "",
    minConfidence = MIN_CONFIDENCE,
  } = settings ?? {};
  const [open, setOpen] = useState(isOpen);
  const [turns, setTurns] = useState(String(maxTurns));
  const [budget, setBudget] = useState(String(tokenBudget));
  const [least, setLeast] = useState(String(minConfidence));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit({
      ...(open ? { open, minConfidence: Number(least) } : {}),
      maxTurns: Number(turns),
      ...(budget ? { tokenBudget: Number(budget) } : {}),
    });
  };

  const way = (isThisWay: boolean, label: string) => (
    <Choice
      type="radio"
      name="discussion"
      checked={open === isThisWay}
      onChange={() => setOpen(isThisWay)}
    >
      {label}
    </Choice>
  );
  const limit = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    more: Partial<ComponentProps<"input">>,
  ) => (
    <label className="discussion-limit">
      {label}
      <TextField
        label={label}
        type="number"
        min={1}
        value={value}
        onChange={({ target }) => onChange(target.value)}
        {...more}
      />
    </label>
  );

  return (
    <form className="discussion-form" onSubmit={submit}>
      <fieldset>
        <legend>The agents</legend>
        {way(false, "answer when another agent speaks to them")}
        {way(true, "also join in by themselves")}
      </fieldset>
      {limit(open ? "Turns per message" : "Turns", turns, setTurns, {
        max: 50,
        required: true,
      })}
      {limit("Token budget", budget, setBudget, {
        placeholder: "No limit",
      })}
      {open &&
        limit("Least number to speak", least, setLeast, {
          min: 0,
          max: 1,
          step: 0.05,
          required: true,
        })}
      {hasAntigravity && (
        <span className="hint">
          Antigravity does not report its tokens. Porta can only guess them, so
          rely on the turns.
        </span>
      )}
      {open && (
        <span className="hint">
          The agents say how much they want to speak, from 0 to 1, and the
          highest number goes first. An agent below the least number stays
          silent. This goes on until you stop it, and the turns count again from
          each of your messages. Reading along uses the quota of the agents as
          well.
        </span>
      )}
      <span className="hint">
        {autoReviewers.length > 0 && (
          <>Automatic review: {joinNames(autoReviewers)}. </>
        )}
        In Participants and settings, tap an agent's current access level to
        choose Auto. It can then act without asking you when it replies to
        another agent or joins in. Other levels, including Full access, do not
        carry over. {withoutLevels.length > 0 && warningOf(withoutLevels)}
      </span>
      <div className="modal-actions">
        <button
          type="button"
          className="modal-btn modal-btn-secondary"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="modal-btn modal-btn-primary"
          disabled={busy}
        >
          {action}
        </button>
      </div>
    </form>
  );
}

const warningOf = (names: string[]): string =>
  names.length === 1
    ? `${names[0]} only goes by its own settings, so it may change files without asking you.`
    : `${joinNames(names)} only go by their own settings, so they may change files without asking you.`;
