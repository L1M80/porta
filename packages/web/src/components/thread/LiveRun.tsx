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
import { AtWork } from "../AtWork";
import { Bubble } from "../Message";
import { Outcome } from "../Outcome";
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
  const stop = async () => {
    setStopping(true);
    setStopping(await act(() => threadsApi.cancelRun(threadId, run.id)));
  };

  return (
    <AtWork
      name={participant.name}
      adapterId={participant.agent?.adapterId}
      state={isStopping ? STOPPING : state}
      notes={
        <>
          {run.automatic && <span>automatic turn</span>}
          {isOneOfMany && !isStopping && (
            <button
              type="button"
              className="btn small stop-btn"
              onClick={() => void stop()}
            >
              Stop
            </button>
          )}
        </>
      }
    >
      {problem && <Problem>{problem}</Problem>}
      {run.hint && (
        <Outcome
          text={run.hint}
          actions={
            isHeldUp(run) &&
            ownChat && (
              <Link className="btn small" to={ownChat}>
                Open its own chat
              </Link>
            )
          }
        />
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
      <div className="steps" onClick={() => setFirstShown(hidden)}>
        <ActivityList
          activity={steps.slice(hidden)}
          approvals={[]}
          machine={machine}
        />
      </div>
      {draft && <Bubble text={draft} machine={machine} />}
      {pending.map(({ id, request }) => (
        <ApprovalCard
          key={id}
          request={request}
          status="waiting"
          machine={machine}
          onRespond={async (response) => {
            await threadsApi.respond(threadId, id, response);
          }}
        />
      ))}
    </AtWork>
  );
}
