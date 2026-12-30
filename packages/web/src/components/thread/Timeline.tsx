import { useMemo, useRef } from "react";
import { LastAnswer } from "../../hooks/useApprovalResponse";
import type {
  EnvironmentInfo,
  Message,
  Participant,
  Run,
} from "../../contract";
import { stateOfRun } from "../../transforms/agentState";
import { isReadingAlong } from "../../transforms/discussion";
import type { ThreadState } from "../../transforms/threadState";
import { liveRuns } from "../../transforms/threadTimeline";
import { otherMachine } from "../../utils/agents";
import { ownChatUrl } from "../../utils/threadUrl";
import { History } from "./History";
import { LiveRun } from "./LiveRun";

interface Props {
  state: ThreadState;
  environments: EnvironmentInfo[];
  onReply: (message: Message, quote?: string) => void;
  onShare: (participant: Participant, message: Message) => void;
  /** The run whose steps the work panel has right now. */
  shownRun?: string;
  onShowRun: (runId: string) => void;
}

/** Everything that was said, and the agents at work below it. */
export function Timeline({
  state,
  environments,
  onReply,
  onShare,
  shownRun,
  onShowRun,
}: Props) {
  const { thread, messages, runs, activity, drafts } = state;
  const { approvals: approvalsById } = state;
  const lastAnswer = useRef(null);
  const working = liveRuns(runs);
  const shown = working.filter((run) => !isReadingAlong(state, run));
  const { id: threadId, participants } = thread;
  const agentOf = (run: Run) =>
    participants.find(({ id }) => id === run.participantId)!;
  const isShared =
    participants.filter(({ kind }) => kind === "agent").length > 1;
  const approvals = useMemo(
    () => Object.values(approvalsById),
    [approvalsById],
  );

  return (
    <LastAnswer.Provider value={lastAnswer}>
      <History
        thread={thread}
        messages={messages}
        runs={runs}
        approvals={approvals}
        environments={environments}
        isShared={isShared}
        onReply={onReply}
        onShare={onShare}
        shownRun={shownRun}
        onShowRun={onShowRun}
      />
      {shown.map((run) => (
        <LiveRun
          key={run.id}
          threadId={threadId}
          run={run}
          participant={agentOf(run)}
          state={stateOfRun(state, run)}
          machine={otherMachine(environments, agentOf(run).agent!)}
          activity={activity[run.id]}
          approvals={approvals.filter(({ runId }) => runId === run.id)}
          draft={drafts[run.id]}
          ownChat={ownChatUrl(thread, agentOf(run).agent!)}
          isShared={isShared}
          isOneOfMany={working.length > 1}
          isShown={run.id === shownRun}
          onShowSteps={() => onShowRun(run.id)}
        />
      ))}
    </LastAnswer.Provider>
  );
}
