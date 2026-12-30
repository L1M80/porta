import { useMemo } from "react";
import type { EnvironmentInfo, Run, RunActivity } from "../../contract";
import { stateOfRun } from "../../transforms/agentState";
import { isUnfinished, type ThreadState } from "../../transforms/threadState";
import { hasWork, turnsWithWork } from "../../transforms/threadWork";
import { otherMachine } from "../../utils/agents";
import { messagePreview } from "../../utils/messagePreview";
import { stepsLabel } from "../../utils/stepsLabel";
import { timeOf } from "../../utils/timeOf";
import { ChatArea } from "../ChatArea";
import { Quote } from "../Quote";
import { TurnPicker } from "../TurnPicker";
import { Spinner } from "../ui/Busy";
import { Problem } from "../ui/Problem";
import { ActivityList } from "./ActivityList";
import { RunOutcome } from "./RunOutcome";
import { TaskLink } from "./TaskLink";

interface Props {
  state: ThreadState;
  environments: EnvironmentInfo[];
  /** The turn that is open. */
  run: Run;
  onShowTurn: (runId: string) => void;
  /** Its steps, as far as this page has them. */
  activity?: RunActivity[];
  isLoading: boolean;
  /** Why the steps are not here. */
  problem?: string;
  onRetry: () => void;
}

const NO_ACTIVITY: RunActivity[] = [];
const nothingOlder = async () => 0;

/** The steps of one turn in a thread, and what the human decided in it. */
export function ThreadActivity({
  state,
  environments,
  run,
  onShowTurn,
  activity = NO_ACTIVITY,
  isLoading,
  problem,
  onRetry,
}: Props) {
  const { thread, messages, approvals: approvalsById } = state;
  const personOf = (id: string) =>
    thread.participants.find((person) => person.id === id);
  const approvals = useMemo(
    () => Object.values(approvalsById).filter(({ runId }) => runId === run.id),
    [approvalsById, run.id],
  );
  const { name = "", agent } = personOf(run.participantId) ?? {};
  const isLive = isUnfinished(run);
  const steps = isLive ? activity.length : (run.steps ?? 0);
  const question = messages.find(({ id }) => id === run.triggerId);

  return (
    <>
      <TurnPicker
        turns={turnsWithWork(state, run.id).map((turn) => ({
          value: turn.id,
          label: [
            personOf(turn.participantId)?.name,
            turn.finishedAt && timeOf(turn.finishedAt),
          ]
            .filter(Boolean)
            .join(" · "),
          note: isUnfinished(turn)
            ? stateOfRun(state, turn)
            : hasWork(turn, Object.values(approvalsById)) &&
              stepsLabel(turn.steps ?? 0),
        }))}
        value={run.id}
        onChange={onShowTurn}
        adapterId={agent?.adapterId}
        notes={[
          isLive && stateOfRun(state, run),
          steps > 0 && stepsLabel(steps),
          run.role === "driver" && "Driver",
          run.role === "reviewer" && "Reviewer",
          run.automatic && "automatic turn",
        ]}
      >
        <TaskLink id={run.taskId} />
        {question && (
          <Quote
            author={personOf(question.authorId)?.name}
            text={messagePreview(question)}
          />
        )}
      </TurnPicker>
      <ChatArea
        key={run.id}
        count={activity.length + approvals.length}
        startsAtTop={!isLive}
        hasMore={false}
        loadOlder={nothingOlder}
      >
        <ActivityList
          activity={activity}
          isLive={isLive}
          approvals={approvals}
          machine={agent && otherMachine(environments, agent)}
        />
        {isLoading && <Spinner />}
        {!isLoading && !problem && activity.length + approvals.length === 0 && (
          <p className="hint">{isLive ? "No steps yet." : "No steps."}</p>
        )}
        {problem && (
          <>
            <Problem>{problem}</Problem>
            <button type="button" className="text-btn" onClick={onRetry}>
              Try again
            </button>
          </>
        )}
        {!isLive && (
          <RunOutcome
            threadId={thread.id}
            run={run}
            name={name}
            canRetry={false}
          />
        )}
      </ChatArea>
    </>
  );
}
