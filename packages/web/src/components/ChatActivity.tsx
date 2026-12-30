import { useState } from "react";
import type { ChatTurn } from "../transforms/chatTurns";
import { newestPlan } from "../transforms/livePlan";
import { ANTIGRAVITY, LOCAL_ANTIGRAVITY } from "../utils/agents";
import { messagePreview } from "../utils/messagePreview";
import { stepsLabel } from "../utils/stepsLabel";
import { ChatArea } from "./ChatArea";
import { StepList } from "./StepList";
import { TurnPicker } from "./TurnPicker";

interface Props {
  turns: ChatTurn[];
  /** The turn that is open. */
  turn: ChatTurn;
  /** What the human has opened. It stays the same when the turn gets longer. */
  id: string;
  onShowTurn: (turn: ChatTurn) => void;
  /** The turn that goes on, or waits for the human. */
  live?: ChatTurn;
  /** What Antigravity does in it. */
  state?: string;
  /** Antigravity is at work on it, and does not wait. */
  isRunning: boolean;
  loadOlder: () => Promise<number>;
}

/** The steps of one turn in a chat with Antigravity. */
export function ChatActivity({
  turns,
  turn,
  id,
  onShowTurn,
  live,
  state,
  isRunning,
  loadOlder,
}: Props) {
  const { entries, isCut, steps } = turn;
  const isLive = turn === live;

  // It leaves its message while the agent follows it, and does not go back as
  // long as the panel is open.
  const plan = newestPlan(entries);
  const isPlanLive = isLive && isRunning;
  const [pinnedStep, setPinnedStep] = useState<number>();
  if (plan && isPlanLive && plan.stepIndex !== pinnedStep) {
    setPinnedStep(plan.stepIndex);
  }

  return (
    <>
      <TurnPicker
        turns={turns
          .filter((one) => one.steps > 0 || one === turn || one === live)
          .map((one) => ({
            value: String(one.start),
            label: nameOf(one),
            note:
              one === live
                ? state
                : one.steps > 0 && stepsLabel(one.steps, one.isCut),
          }))
          .reverse()}
        value={String(turn.start)}
        onChange={(start) =>
          onShowTurn(turns.find((one) => String(one.start) === start)!)
        }
        adapterId={LOCAL_ANTIGRAVITY.adapterId}
        notes={[
          ANTIGRAVITY,
          isLive && state,
          steps > 0 && stepsLabel(steps, isCut),
        ]}
      />
      <ChatArea
        key={id}
        count={entries.length}
        startsAtTop={!isLive}
        hasMore={isCut}
        loadOlder={loadOlder}
      >
        <StepList
          entries={entries}
          plan={plan?.stepIndex === pinnedStep ? plan : undefined}
          isPlanLive={isPlanLive}
        />
        {entries.length === 0 && (
          <p className="hint">{isLive ? "No steps yet." : "No steps."}</p>
        )}
      </ChatArea>
    </>
  );
}

/** A turn is known by what the human wanted. */
const nameOf = ({ question }: ChatTurn): string =>
  question
    ? messagePreview({ text: question.content, images: question.attachments })
    : "Earlier turn";
