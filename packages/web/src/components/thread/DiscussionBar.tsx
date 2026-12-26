import { useState, type FormEvent } from "react";
import { threadsApi } from "../../api/threads";
import type { Discussion, DiscussionRequest } from "../../contract";
import { useAction } from "../../hooks/useAction";
import { usedUp } from "../../transforms/discussion";
import { joinNames } from "../../utils/agents";

const DEFAULT_TURNS = 6;

interface Props {
  threadId: string;
  discussion?: Discussion;
  /** Set when an agent has spoken to another one, and nobody answers. */
  openQuestion?: { from: string; to: string };
  /** An agent works, or is about to. */
  isWorking: boolean;
  /** The agent that reads the newest messages, when nobody else works. */
  listener?: string;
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
  listener,
  withoutLevels,
  hasAntigravity,
}: Props) {
  const [choosing, setChoosing] = useState(false);
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState(String(DEFAULT_TURNS));
  const [budget, setBudget] = useState("");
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
      ...(open ? { open } : {}),
      maxTurns: Number(turns),
      ...(budget ? { tokenBudget: Number(budget) } : {}),
    });
  };
  const button = (label: string, action: "pause" | "resume" | "stop") => (
    <button
      type="button"
      className={`thread-btn ${action === "resume" ? "primary" : ""}`}
      disabled={busy}
      onClick={() => void act({ action })}
    >
      {label}
    </button>
  );

  const way = (isThisWay: boolean, label: string) => (
    <label>
      <input
        type="radio"
        name="discussion"
        checked={open === isThisWay}
        onChange={() => setOpen(isThisWay)}
      />
      {label}
    </label>
  );

  const isRunning = discussion && discussion.status !== "ended";
  return (
    <div className="discussion-bar" role="region" aria-label="Discussion">
      {isRunning ? (
        <>
          <span className="discussion-text">
            {discussion.status === "paused"
              ? `Paused. ${discussion.note ?? ""}`
              : isWorking
                ? workOf(discussion, listener)
                : restOf(discussion)}{" "}
            <span className="thread-hint">{progressOf(discussion)}</span>
          </span>
          {discussion.status === "active"
            ? button("Pause", "pause")
            : button("Resume", "resume")}
          {button("Stop", "stop")}
        </>
      ) : choosing ? (
        <form className="discussion-form" onSubmit={start}>
          <fieldset>
            <legend>The agents</legend>
            {way(false, "answer when another agent speaks to them")}
            {way(true, "also join in by themselves")}
          </fieldset>
          <label>
            {open ? "Turns per message" : "Turns"}
            <input
              type="number"
              className="text-field"
              min={1}
              max={50}
              required
              value={turns}
              onChange={({ target }) => setTurns(target.value)}
            />
          </label>
          <label>
            Token budget
            <input
              type="number"
              className="text-field"
              min={1}
              placeholder="No limit"
              value={budget}
              onChange={({ target }) => setBudget(target.value)}
            />
          </label>
          <button type="submit" className="thread-btn primary" disabled={busy}>
            Start
          </button>
          <button
            type="button"
            className="thread-btn"
            onClick={() => setChoosing(false)}
          >
            Cancel
          </button>
          {hasAntigravity && (
            <span className="thread-hint">
              Antigravity does not report its tokens. Porta can only guess them,
              so rely on the turns.
            </span>
          )}
          {open && (
            <span className="thread-hint">
              This goes on until you stop it, and the turns count again from
              each of your messages. Agents with nothing to add stay silent, but
              reading along uses their quota as well.
            </span>
          )}
          <span className="thread-hint">
            On a turn like this, agents ask you before they change files, unless
            their own settings allow it.{" "}
            {withoutLevels.length > 0 && warningOf(withoutLevels)}
          </span>
        </form>
      ) : (
        <>
          <span className="discussion-text">
            {openQuestion
              ? `${openQuestion.from} spoke to ${openQuestion.to}.`
              : discussion
                ? endOf(discussion)
                : "Agents answer only when you ask them."}
          </span>
          <button
            type="button"
            className={`thread-btn ${openQuestion ? "primary" : ""}`}
            onClick={() => setChoosing(true)}
          >
            Let them discuss
          </button>
        </>
      )}
      {problem && (
        <div className="discussion-problem" role="alert">
          {problem}
        </div>
      )}
    </div>
  );
}

const warningOf = (names: string[]): string =>
  names.length === 1
    ? `${names[0]} only goes by its own settings, so it may change files without asking you.`
    : `${joinNames(names)} only go by their own settings, so they may change files without asking you.`;

function workOf({ open }: Discussion, listener: string | undefined): string {
  if (!open) return "The agents answer each other.";
  return listener
    ? `${listener} is reading along.`
    : "The agents talk to each other.";
}

/** Why nobody works. Only a message of the human changes that. */
function restOf(discussion: Discussion): string {
  const limit = usedUp(discussion);
  const reason = !discussion.open
    ? "No agent has a question to answer."
    : limit === "turns"
      ? `The agents have used all ${discussion.maxTurns} turns.`
      : limit === "tokens"
        ? "The agents have used up their budget."
        : "No agent has anything to add.";
  return `${reason} Write a message to go on.`;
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
