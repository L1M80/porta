import { useState, type ComponentProps, type FormEvent } from "react";
import { MIN_CONFIDENCE } from "../../../../proxy/src/hub/listeners.js";
import { threadsApi } from "../../api/threads";
import type { Discussion, DiscussionRequest } from "../../contract";
import { useAction } from "../../hooks/useAction";
import { usedUp } from "../../transforms/discussion";
import { joinNames } from "../../utils/agents";
import { Choice, TextField } from "../ui/Field";
import { Problem } from "../ui/Problem";

const DEFAULT_TURNS = 6;

interface Props {
  threadId: string;
  discussion?: Discussion;
  /** Set when an agent has spoken to another one, and nobody answers. */
  openQuestion?: { from: string; to: string };
  /** An agent works, or is about to. */
  isWorking: boolean;
  /** Agents have said how much they want to speak about the newest message. */
  hasNumbers: boolean;
  /** The agents that read the newest messages, when nobody else works. */
  listeners: string[];
  /** Agents that Porta cannot tell to ask before they change something. */
  withoutLevels: string[];
  /** Antigravity is there. It does not report its tokens. */
  hasAntigravity: boolean;
}

/** Lets agents talk to each other, within limits the human sets. */
export function DiscussionBar({
  threadId,
  discussion,
  openQuestion,
  isWorking,
  hasNumbers,
  listeners,
  withoutLevels,
  hasAntigravity,
}: Props) {
  const {
    maxTurns = DEFAULT_TURNS,
    tokenBudget = "",
    minConfidence = MIN_CONFIDENCE,
  } = discussion ?? {};
  const [choosing, setChoosing] = useState(false);
  // The next discussion begins with what the human chose for the last one.
  const [open, setOpen] = useState(discussion?.open ?? false);
  const [turns, setTurns] = useState(String(maxTurns));
  const [budget, setBudget] = useState(String(tokenBudget));
  const [least, setLeast] = useState(String(minConfidence));
  const { problem, busy, run } = useAction();

  const act = async (request: DiscussionRequest) => {
    if (await run(() => threadsApi.discuss(threadId, request))) {
      setChoosing(false);
    }
  };
  const start = (event: FormEvent) => {
    event.preventDefault();
    void act({
      action: "start",
      ...(open ? { open, minConfidence: Number(least) } : {}),
      maxTurns: Number(turns),
      ...(budget ? { tokenBudget: Number(budget) } : {}),
    });
  };
  const button = (label: string, action: "pause" | "resume" | "stop") => (
    <button
      type="button"
      className="main-header-btn"
      disabled={busy}
      onClick={() => void act({ action })}
    >
      {label}
    </button>
  );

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

  const isRunning = discussion && discussion.status !== "ended";
  const isPaused = discussion?.status === "paused";
  return (
    <div className="discussion-bar" role="region" aria-label="Discussion">
      {isRunning ? (
        <>
          <span className="discussion-text">
            {isPaused ? (
              `Paused. ${discussion.note ?? ""}`
            ) : isWorking ? (
              <>
                {workOf(discussion, listeners)}{" "}
                <span className="hint">{progressOf(discussion)}</span>
              </>
            ) : (
              restOf(discussion, hasNumbers)
            )}
          </span>
          {isPaused && button("Resume", "resume")}
          {isWorking && !isPaused && button("Pause", "pause")}
          {/* While nobody works, there is nothing to stop. */}
          {button(isWorking ? "Stop" : "Turn off", "stop")}
        </>
      ) : choosing ? (
        <form className="discussion-form" onSubmit={start}>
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
              Antigravity does not report its tokens. Porta can only guess them,
              so rely on the turns.
            </span>
          )}
          {open && (
            <span className="hint">
              The agents say how much they want to speak, from 0 to 1, and the
              highest number goes first. An agent below the least number stays
              silent. This goes on until you stop it, and the turns count again
              from each of your messages. Reading along uses the quota of the
              agents as well.
            </span>
          )}
          <span className="hint">
            When they answer each other, agents ask you before they change
            files, unless their own settings allow it.{" "}
            {withoutLevels.length > 0 && warningOf(withoutLevels)}
          </span>
          <div className="modal-actions">
            <button
              type="button"
              className="modal-btn modal-btn-secondary"
              onClick={() => setChoosing(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="modal-btn modal-btn-primary"
              disabled={busy}
            >
              Start
            </button>
          </div>
        </form>
      ) : (
        <>
          <span className="discussion-text">
            {[
              discussion && endOf(discussion),
              openQuestion &&
                `${openQuestion.from} spoke to ${openQuestion.to}.`,
            ]
              .filter(Boolean)
              .join(" ") || "Agents answer only when you ask them."}
          </span>
          <button
            type="button"
            className="main-header-btn"
            onClick={() => setChoosing(true)}
          >
            Let them discuss
          </button>
        </>
      )}
      {problem && <Problem>{problem}</Problem>}
    </div>
  );
}

const warningOf = (names: string[]): string =>
  names.length === 1
    ? `${names[0]} only goes by its own settings, so it may change files without asking you.`
    : `${joinNames(names)} only go by their own settings, so they may change files without asking you.`;

function workOf({ open }: Discussion, listeners: string[]): string {
  if (!open) return "The agents answer each other.";
  if (listeners.length === 0) return "The agents talk to each other.";
  return `${joinNames(listeners)} ${listeners.length === 1 ? "is" : "are"} reading along.`;
}

/** Why nobody works. Only a message of the human changes that. */
function restOf(discussion: Discussion, hasNumbers: boolean): string {
  if (!discussion.open) return "No agent has a question to answer.";
  const limit = usedUp(discussion);
  const { minConfidence = MIN_CONFIDENCE } = discussion;
  if (!limit)
    return hasNumbers
      ? `Nobody speaks, because all numbers are below ${minConfidence}.`
      : "No agent has anything to add.";
  return limit === "turns"
    ? `All ${discussion.maxTurns} turns are used. Write a message to go on.`
    : "The budget is used up. Write a message to go on.";
}

function tokens(count: number): string {
  return count < 1_000
    ? `${count} tokens`
    : `${Math.round(count / 1_000)}k tokens`;
}

function progressOf(discussion: Discussion): string {
  const { turnsUsed, maxTurns, tokensUsed, tokenBudget, tokensEstimated } =
    discussion;
  const parts = [`${turnsUsed} of ${maxTurns} turns`];
  if (tokensUsed > 0 || tokenBudget) {
    const used = `${tokensEstimated ? "about " : ""}${tokens(tokensUsed)}`;
    parts.push(tokenBudget ? `${used} of ${tokens(tokenBudget)}` : used);
  }
  return parts.join(" · ");
}

function endOf({ endReason, turnsUsed, tokensUsed }: Discussion): string {
  const turns = turnsUsed === 1 ? "1 turn" : `${turnsUsed} turns`;
  switch (endReason) {
    case "turn_limit":
      return `The discussion used all ${turns}.`;
    case "token_budget":
      return `The discussion used up its budget (${tokens(tokensUsed)}).`;
    case "too_few_agents":
      return "The discussion ended because only one agent was left.";
    default:
      return `The discussion ended after ${turns}.`;
  }
}
