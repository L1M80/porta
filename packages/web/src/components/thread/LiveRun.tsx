import { useState } from "react";
import { activityCounts } from "../../../../proxy/src/activity-counts.js";
import { Link } from "react-router-dom";
import { threadsApi } from "../../api/threads";
import type {
  AgentMessageItem,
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
import { TurnLine } from "../TurnLine";
import { CopyButton } from "../ui/CopyButton";
import { Problem } from "../ui/Problem";
import { TaskLink } from "./TaskLink";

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
  /** The work panel has its steps right now. */
  isShown: boolean;
  onShowSteps: () => void;
}

/** An agent at work: what it says and what it asks. Its steps stand apart. */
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
  isShown,
  onShowSteps,
}: Props) {
  const [stopping, setStopping] = useState(false);
  const { problem, run: act } = useAction();
  const pending = approvals.filter(({ status }) => status === "pending");
  const acknowledgement = run.bid ? undefined : run.acknowledgement;
  const words = draft || lastWords(activity, acknowledgement);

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
          notes={[
            run.role === "driver" && "Driver",
            run.role === "reviewer" && "Reviewer",
            run.automatic && "automatic turn",
            run.automatic && run.access === "full" && "Full access",
          ]}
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
      {run.takeoverOf && run.notice && (
        <p className="work-note" role="status">
          {run.notice}
        </p>
      )}
      {acknowledgement && !run.progressId && (
        <Bubble text={acknowledgement} machine={machine} />
      )}
      {!run.bid &&
        !run.acknowledgement &&
        !words &&
        !run.hint &&
        !isStopping &&
        !activity.length &&
        !pending.length && (
          <span className="hint" role="status">
            {run.roundId && run.status === "queued"
              ? "Waiting for the speaking order."
              : run.continueAfter && run.status === "queued"
                ? "Waiting for the previous turn to stop…"
                : run.nativeTurnId
                  ? "Request received by the agent."
                  : "Received by Porta. Waiting for the agent…"}
          </span>
        )}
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
      {words && (
        <Bubble
          text={words}
          machine={machine}
          actions={<CopyButton text={words} />}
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
      <TaskLink id={run.taskId}>
        <TurnLine
          state={stateNow}
          isBusy={pending.length === 0}
          steps={activity.length}
          counts={activityCounts(activity)}
          isShown={isShown}
          onOpen={onShowSteps}
        />
      </TaskLink>
    </Turn>
  );
}

/**
 * What the agent has told everybody last, so that it does not vanish while the
 * agent goes on to its next step. Porta decides which words are the first for
 * everybody. They already stand on their own, and nothing before them counts.
 */
function lastWords(activity: RunActivity[], first?: string): string {
  if (!first) return "";
  const said = activity.flatMap(({ item }) =>
    item.kind === "agent_message" && isPublic(item) ? [item.text] : [],
  );
  const isFirst = (text: string) => text.trim().startsWith(first);
  return said.slice(said.findIndex(isFirst) + 1).at(-1) ?? "";
}

/** A text can also be the plan of the agent, or not be finished. */
const isPublic = ({
  text,
  plan,
  reasoning,
  status = "done",
}: AgentMessageItem): boolean =>
  status === "done" &&
  text.trim() !== "" &&
  ![plan?.trim(), reasoning?.trim()].includes(text.trim());
