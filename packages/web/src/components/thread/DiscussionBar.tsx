import { useState } from "react";
import { MIN_CONFIDENCE } from "../../../../proxy/src/hub/listeners.js";
import { threadsApi } from "../../api/threads";
import type { Discussion, DiscussionRequest } from "../../contract";
import { useAction } from "../../hooks/useAction";
import { usedUp } from "../../transforms/discussion";
import { joinNames } from "../../utils/agents";
import { IconGear } from "../Icons";
import { IconButton } from "../ui/IconButton";
import { Problem } from "../ui/Problem";
import { DiscussionForm } from "./DiscussionForm";

interface Props {
  threadId: string;
  discussion?: Discussion;
  /** Set when an agent has spoken to another one, and nobody answers. */
  openQuestion?: { from: string; to: string };
  /** An agent works, or is about to. */
  isWorking: boolean;
  /** The bids for the newest message are all below the minimum. */
  belowMinimum: boolean;
  /** The agents that read the newest messages, when nobody else works. */
  listeners: string[];
  /** Agents that Porta cannot tell to ask before they change something. */
  withoutLevels: string[];
  /** Agents that review their own actions in this discussion. */
  autoReviewers: string[];
  /** Antigravity is there. It does not report its tokens. */
  hasAntigravity: boolean;
}

/** Lets agents talk to each other, within limits the human sets. */
export function DiscussionBar({
  threadId,
  discussion,
  openQuestion,
  isWorking,
  belowMinimum,
  listeners,
  withoutLevels,
  autoReviewers,
  hasAntigravity,
}: Props) {
  const [choosing, setChoosing] = useState(false);
  const { problem, busy, run } = useAction();
  const isRunning = discussion && discussion.status !== "ended";
  const isPaused = discussion?.status === "paused";

  const act = async (request: DiscussionRequest) => {
    if (await run(() => threadsApi.discuss(threadId, request))) {
      setChoosing(false);
    }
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

  return (
    <div className="discussion-bar" role="region" aria-label="Discussion">
      {choosing ? (
        <DiscussionForm
          settings={discussion}
          action={isRunning ? "Save" : "Start"}
          busy={busy}
          withoutLevels={withoutLevels}
          autoReviewers={autoReviewers}
          hasAntigravity={hasAntigravity}
          onSubmit={(settings) =>
            void act({ action: isRunning ? "change" : "start", ...settings })
          }
          onCancel={() => setChoosing(false)}
        />
      ) : isRunning ? (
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
              restOf(discussion, belowMinimum)
            )}
          </span>
          <IconButton
            icon={<IconGear size={14} />}
            label="Change the settings"
            onClick={() => setChoosing(true)}
          />
          {isPaused && button("Resume", "resume")}
          {isWorking && !isPaused && button("Pause", "pause")}
          {/* While nobody works, there is nothing to stop. */}
          {button(isWorking ? "Stop" : "Turn off", "stop")}
        </>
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

function workOf({ open }: Discussion, listeners: string[]): string {
  if (!open) return "The agents answer each other.";
  if (listeners.length === 0) return "The agents talk to each other.";
  return `${joinNames(listeners)} ${listeners.length === 1 ? "is" : "are"} reading along.`;
}

/** Why nobody works. Only the human changes that. */
function restOf(discussion: Discussion, belowMinimum: boolean): string {
  if (!discussion.open) return "No agent has a question to answer.";
  const limit = usedUp(discussion);
  const { minConfidence = MIN_CONFIDENCE } = discussion;
  if (!limit)
    return belowMinimum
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
