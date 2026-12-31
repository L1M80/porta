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
  delegated?: string[];
  driver?: string;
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
  delegated = [],
  driver,
  hasAntigravity,
  onSubmit,
  onCancel,
}: Props) {
  const editing = action === "Save";
  const newGoal = initialGoal !== undefined && !editing;
  // /goal in a fresh thread defaults to an open discussion. Attaching it
  // to a running one preserves the speakers and the limits already chosen.
  const [style, setStyle] = useState<"direct" | "open" | "roundRobin">(
    newGoal || settings?.open
      ? "open"
      : settings?.roundRobin
        ? "roundRobin"
        : "direct",
  );
  const open = style === "open";
  // An agent can update the goal while the human edits the limits. Follow
  // those updates until the human makes their own choice or starts typing.
  const [choice, setWithGoal] = useState<boolean>();
  const [draft, setGoal] = useState(initialGoal);
  const withGoal =
    choice ?? (draft !== undefined || (editing && !!settings?.goal));
  const goal = draft ?? settings?.goal ?? "";
  const [autoGoals, setAutoGoals] = useState(settings?.autoGoals !== false);
  const [turns, setTurns] = useState(
    newGoal
      ? ""
      : String(
          settings?.maxTurns ??
            (withGoal || settings?.durationMinutes ? "" : DEFAULT_TURNS),
        ),
  );
  const [hours, setHours] = useState(
    !newGoal && settings?.durationMinutes
      ? String(settings.durationMinutes / 60)
      : "",
  );
  const [timed, setTimed] = useState(!!settings?.durationMinutes);
  const [budget, setBudget] = useState(String(settings?.tokenBudget ?? ""));
  const [least, setLeast] = useState(
    String(settings?.minConfidence ?? MIN_CONFIDENCE),
  );
  const [limitEdited, setLimitEdited] = useState(false);
  const toggleGoal = () => {
    if (withGoal) {
      if (!hours && !turns) setTurns(String(DEFAULT_TURNS));
      setTimed(!!hours);
    } else {
      if (timed || (!editing && !limitEdited && !settings?.maxTurns))
        setTurns("");
      if (!timed) setHours("");
    }
    // Otherwise an agent could bring back the goal that the human removes.
    if (editing && settings?.goal)
      setAutoGoals(!withGoal && settings.autoGoals !== false);
    setWithGoal(!withGoal);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (withGoal && !goal.trim()) return;
    onSubmit({
      ...(open ? { open, minConfidence: Number(least) } : {}),
      ...(style === "roundRobin" ? { roundRobin: true } : {}),
      ...(withGoal ? { goal: goal.trim() } : {}),
      ...(autoGoals ? {} : { autoGoals }),
      ...((withGoal ? !!turns : !timed)
        ? { maxTurns: Number(turns || DEFAULT_TURNS) }
        : {}),
      ...((withGoal ? !!hours : timed)
        ? { durationMinutes: Number(hours || 8) * 60 }
        : {}),
      ...(budget ? { tokenBudget: Number(budget) } : {}),
    });
  };

  const way = (kind: typeof style, label: string) => (
    <Choice
      type="radio"
      name="discussion"
      checked={style === kind}
      onChange={() => setStyle(kind)}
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
      <div className="discussion-fields">
        <fieldset>
          <legend>The agents</legend>
          {way("direct", "answer when another agent speaks to them")}
          {way("open", "also join in by themselves")}
          {way("roundRobin", "take turns in order")}
        </fieldset>
        <fieldset>
          <legend>Goal</legend>
          <Choice type="checkbox" checked={withGoal} onChange={toggleGoal}>
            Work toward a goal
          </Choice>
          {!withGoal && (
            <Choice
              type="checkbox"
              checked={autoGoals}
              onChange={() => {
                if (autoGoals) setWithGoal(false);
                setAutoGoals(!autoGoals);
              }}
            >
              Let agents set goals
            </Choice>
          )}
        </fieldset>
        {withGoal && (
          <textarea
            className="text-field discussion-goal"
            aria-label="Goal"
            placeholder="What should be true when the work is done?"
            required
            maxLength={4096}
            rows={2}
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
          />
        )}
        {!withGoal && (
          <fieldset>
            <legend>Limit</legend>
            <Choice
              type="radio"
              name="limit"
              checked={!timed}
              onChange={() => {
                setTimed(false);
                setTurns(turns || String(DEFAULT_TURNS));
                setLimitEdited(true);
              }}
            >
              By turns
            </Choice>
            <Choice
              type="radio"
              name="limit"
              checked={timed}
              onChange={() => {
                setTimed(true);
                setHours(hours || "8");
                setLimitEdited(true);
              }}
            >
              By time
            </Choice>
          </fieldset>
        )}
        {(withGoal || !timed) &&
          limit(
            withGoal
              ? "Turns (optional)"
              : open
                ? "Turns per message"
                : "Turns",
            turns,
            (value) => {
              setTurns(value);
              setLimitEdited(true);
            },
            {
              max: 50,
              required: !withGoal,
              placeholder: withGoal ? "No limit" : undefined,
            },
          )}
        {(withGoal || timed) &&
          limit(
            withGoal ? "Hours (optional)" : "Hours",
            hours,
            (value) => {
              setHours(value);
              setLimitEdited(true);
            },
            {
              min: 0.25,
              max: 24,
              step: 0.25,
              required: !withGoal,
              placeholder: withGoal ? "No limit" : undefined,
            },
          )}
        {limit("Token budget", budget, setBudget, { placeholder: "No limit" })}
        {open &&
          limit("Least number to speak", least, setLeast, {
            min: 0,
            max: 1,
            step: 0.05,
            required: true,
          })}
        {withGoal && (
          <span className="hint">
            When the discussion goes quiet, an agent checks progress and
            continues the work. A different agent verifies the result. The first
            limit reached stops new turns. With no limits, the team can keep
            using your quota.
          </span>
        )}
        {(withGoal ? !!hours : timed) && (
          <span className="hint">
            Up to 24 hours, including pauses. Messages do not reset the clock. A
            reply in progress can finish after the deadline.
          </span>
        )}
        {hasAntigravity && (
          <span className="hint">
            Antigravity does not report its tokens. Porta can only estimate
            them.
          </span>
        )}
        {open && (
          <span className="hint">
            The agents say how much they want to speak, from 0 to 1. The highest
            number at or above the minimum goes first.{" "}
            {withGoal
              ? "Direct questions and goal checks do not need a bid. "
              : !timed && "Each of your messages resets the turns and budget. "}
            Reading along also uses the agents' quota.
          </span>
        )}
        <span className="hint">
          {autoReviewers.length > 0 && (
            <>Automatic review: {joinNames(autoReviewers)}. </>
          )}
          {delegated.length > 0 && <>Full access: {joinNames(delegated)}. </>}
          {driver && (
            <>Driver: {driver}. Assigned work and a sole Reviewer skip bids. </>
          )}
          Choose Auto in Participants and settings for automatic review. Full
          access requires separate permission for automatic turns. Reviewers can
          use Auto, but not Full access. Bids stay restricted.{" "}
          {withoutLevels.length > 0 && warningOf(withoutLevels)}
        </span>
      </div>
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
          disabled={busy || (withGoal && !goal.trim())}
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
