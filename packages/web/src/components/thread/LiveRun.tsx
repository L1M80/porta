import { useState } from "react";
import { Link } from "react-router-dom";
import { threadsApi } from "../../api/threads";
import type {
  Participant,
  Run,
  RunActivity,
  ThreadApproval,
} from "../../contract";
import { useAction } from "../../hooks/useAction";
import { isHeldUp, STOPPING } from "../../transforms/agentState";
import { ApprovalCard } from "../ApprovalCard";
import { Bubble, Turn, TurnHeader } from "../Message";
import { InfoCard } from "../StepCard";
import { Typing } from "../ui/Busy";
import { CopyButton } from "../ui/CopyButton";
import { Problem } from "../ui/Problem";
import { ActivityList } from "./ActivityList";

/** Steps to show before the reader asks for all of them. */
const PREVIEW_STEPS = 3;

interface Props {
  threadId: string;
  run: Run;
  participant: Participant;
  /** What the agent does right now. */
  state: string;
  /** Name of the agent's machine, unless it is the one of the server. */
  machine?: string;
  activity?: RunActivity[];
  approvals: ThreadApproval[];
  /** What the agent has written so far. */
  draft?: string;
  /** Address of the page where the human is alone with the agent. */
  ownChat?: string;
  /** More than one agent has taken part, so it matters who works. */
  isShared: boolean;
  /** Others work as well, and the button below the messages stops them all. */
  isOneOfMany: boolean;
}

/** An agent at work: what it does, what it writes and what it asks. */
export function LiveRun({
  threadId,
  run,
  participant,
  state,
  machine,
  activity = [],
  approvals,
  draft = "",
  ownChat,
  isShared,
  isOneOfMany,
}: Props) {
  /** From this step on, all stay where the reader has found them. */
  const [firstShown, setFirstShown] = useState(Infinity);
  const [stopping, setStopping] = useState(false);
  const { problem, run: act } = useAction();
  const pending = approvals.filter(({ status }) => status === "pending");
  // A request says all that there is to say about the step that asks.
  const steps =
    pending.length > 0
      ? activity.filter(({ item }) => item.status !== "waiting")
      : activity;
  const hidden = Math.min(
    firstShown,
    Math.max(0, steps.length - PREVIEW_STEPS),
  );

  // It can have been stopped on another device.
  const isStopping = stopping || (!!run.stopRequestedAt && !problem);
  const stateNow = isStopping ? STOPPING : state;
  const stop = async () => {
    setStopping(true);
    setStopping(await act(() => threadsApi.cancelRun(threadId, run.id)));
  };

  return (
    <Turn aria-label={`${participant.name}: ${stateNow}`}>
      {isShared && (
        <TurnHeader
          name={participant.name}
          adapterId={participant.agent?.adapterId}
          state={stateNow}
          notes={[run.automatic && "automatic turn"]}
        >
          {isOneOfMany && !isStopping && (
            <button
              type="button"
              className="main-header-btn"
              onClick={() => void stop()}
            >
              Stop
            </button>
          )}
        </TurnHeader>
      )}
      {problem && <Problem>{problem}</Problem>}
      {run.hint && (
        <InfoCard
          actions={
            isHeldUp(run) &&
            ownChat && (
              <Link className="main-header-btn" to={ownChat}>
                Open its own chat
              </Link>
            )
          }
        >
          {run.hint}
        </InfoCard>
      )}
      {hidden > 0 && (
        <button
          type="button"
          className="text-btn"
          onClick={() => setFirstShown(0)}
        >
          Show {hidden} earlier {hidden === 1 ? "step" : "steps"}
        </button>
      )}
      {/* Whoever opens a step wants to read it. */}
      <div
        style={{ display: "contents" }}
        onClick={() => setFirstShown(hidden)}
      >
        <ActivityList
          activity={steps.slice(hidden)}
          approvals={[]}
          machine={machine}
        />
      </div>
      {draft && (
        <Bubble
          text={draft}
          machine={machine}
          actions={<CopyButton text={draft} />}
        />
      )}
      {pending.map(({ id, request }) => (
        <ApprovalCard
          key={id}
          request={request}
          status="waiting"
          onRespond={async (response) => {
            await threadsApi.respond(threadId, id, response);
          }}
        />
      ))}
      {pending.length === 0 && <Typing />}
    </Turn>
  );
}
