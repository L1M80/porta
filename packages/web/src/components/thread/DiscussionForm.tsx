import { useState, type ComponentProps, type FormEvent } from "react";
import { MIN_CONFIDENCE } from "../../../../proxy/src/hub/listeners.js";
import type { DiscussionSettings } from "../../contract";
import { joinNames } from "../../utils/agents";
import { Choice, TextField } from "../ui/Field";

const DEFAULT_TURNS = 6;

interface Props {
  /** What to begin with. */
  settings?: DiscussionSettings;
  /** A /goal command opens the form before any agent is asked. */
  initialGoal?: string;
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
  initialGoal,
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
    durationMinutes,
    tokenBudget = "",
    minConfidence = MIN_CONFIDENCE,
  } = settings ?? {};
  const editing = action === "Save";
  const [goalMode, setGoalMode] = useState(
    initialGoal !== undefined || (editing && !!settings?.goal),
  );
  const [goal, setGoal] = useState(initialGoal ?? settings?.goal ?? "");
  const [open, setOpen] = useState(isOpen);
  const [turns, setTurns] = useState(String(maxTurns));
  const [timed, setTimed] = useState(durationMinutes !== undefined);
  const [hours, setHours] = useState(
    String(durationMinutes ? durationMinutes / 60 : 8),
  );
  const [goalHours, setGoalHours] = useState(
    settings?.goal && durationMinutes ? String(durationMinutes / 60) : "",
  );
  const [budget, setBudget] = useState(String(tokenBudget));
  const [least, setLeast] = useState(String(minConfidence));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (goalMode) {
      if (!goal.trim()) return;
      onSubmit({
        goal: goal.trim(),
        ...(goalHours ? { durationMinutes: Number(goalHours) * 60 } : {}),
        ...(budget ? { tokenBudget: Number(budget) } : {}),
      });
      return;
    }
    onSubmit({
      ...(open ? { open, minConfidence: Number(least) } : {}),
      ...(timed
        ? { durationMinutes: Number(hours) * 60 }
        : { maxTurns: Number(turns) }),
      ...(budget ? { tokenBudget: Number(budget) } : {}),
    });
  };

  const way = (isThisWay: boolean, label: string) => (
    <Choice
      type="radio"
      name="discussion"
      checked={!goalMode && open === isThisWay}
      onChange={() => {
        setGoalMode(false);
        setOpen(isThisWay);
      }}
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
        {(!editing || !goalMode) && (
          <>
            {way(false, "answer when another agent speaks to them")}
            {way(true, "also join in by themselves")}
          </>
        )}
        {(!editing || goalMode) && (
          <Choice
            type="radio"
            name="discussion"
            checked={goalMode}
            onChange={() => setGoalMode(true)}
          >
            Work toward a goal
          </Choice>
        )}
      </fieldset>
      {goalMode ? (
        <>
          <textarea
            className="text-field discussion-goal"
            aria-label="Goal"
            placeholder="What should be true when the work is done?"
            required
            maxLength={4096}
            rows={3}
            readOnly={editing}
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
          />
          <span className="hint">
            Agents take turns working and checking the result. A different agent
            must verify it. With no limits they can keep using your quota until
            verified, blocked or stopped.
          </span>
          {limit("Hours (optional)", goalHours, setGoalHours, {
            min: 0.25,
            max: 24,
            step: 0.25,
            placeholder: "No limit",
          })}
        </>
      ) : (
        <>
          <fieldset>
            <legend>Limit</legend>
            <Choice
              type="radio"
              name="limit"
              checked={!timed}
              onChange={() => setTimed(false)}
            >
              By turns
            </Choice>
            <Choice
              type="radio"
              name="limit"
              checked={timed}
              onChange={() => setTimed(true)}
            >
              By time
            </Choice>
          </fieldset>
          {timed
            ? limit("Hours", hours, setHours, {
                min: 0.25,
                max: 24,
                step: 0.25,
                required: true,
              })
            : limit(open ? "Turns per message" : "Turns", turns, setTurns, {
                max: 50,
                required: true,
              })}
        </>
      )}
      {limit("Token budget", budget, setBudget, {
        placeholder: "No limit",
      })}
      {!goalMode &&
        open &&
        limit("Least number to speak", least, setLeast, {
          min: 0,
          max: 1,
          step: 0.05,
          required: true,
        })}
      {(goalMode ? !!goalHours : timed) && (
        <span className="hint">
          Up to 24 hours, with no turn cap. Pauses count. Messages do not reset
          the clock or budget. Agents can finish early or wait for approval. A
          reply in progress can finish after the deadline.
        </span>
      )}
      {hasAntigravity && (
        <span className="hint">
          Antigravity does not report its tokens. Porta can only estimate them.
        </span>
      )}
      {!goalMode && open && (
        <span className="hint">
          The agents say how much they want to speak, from 0 to 1, and the
          highest number goes first. An agent below the least number stays
          silent.{" "}
          {!timed && "Each of your messages resets the turns and budget. "}
          Reading along also uses the agents' quota.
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
          disabled={busy || (goalMode && !goal.trim())}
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
