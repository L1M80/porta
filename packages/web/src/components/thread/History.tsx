import { memo } from "react";
import type {
  EnvironmentInfo,
  Message,
  Participant,
  Run,
  Thread,
  ThreadApproval,
} from "../../contract";
import { bidsOn, cameToNothing } from "../../transforms/discussion";
import { activeAgents, toTimeline } from "../../transforms/threadTimeline";
import { otherMachine } from "../../utils/agents";
import { ownChatUrl } from "../../utils/threadUrl";
import { MessageFrame, MessageHeader } from "../Message";
import { RunDetails } from "./RunDetails";
import { RunOutcome } from "./RunOutcome";
import { ThreadMessage } from "./ThreadMessage";

interface Props {
  thread: Thread;
  messages: Message[];
  runs: Record<string, Run>;
  approvals: ThreadApproval[];
  environments: EnvironmentInfo[];
  onReply: (message: Message, quote?: string) => void;
  onShare: (participant: Participant, message: Message) => void;
}

/**
 * What has been said and done. An agent at work changes its draft many times
 * a second, so this part must not depend on drafts.
 */
export const History = memo(function History({
  thread,
  messages,
  runs,
  approvals,
  environments,
  onReply,
  onShare,
}: Props) {
  const { id: threadId, participants } = thread;
  const shown = Object.values(runs).filter(
    (run) => !cameToNothing(run, approvals),
  );
  const timeline = toTimeline(messages, shown, participants);
  const people = new Map(participants.map((person) => [person.id, person]));
  const messagesById = new Map(
    messages.map((message) => [message.id, message]),
  );
  const askedAgain = new Set(Object.values(runs).map(({ retryOf }) => retryOf));
  const allBids = Object.values(runs).filter(({ bid }) => bid);
  const agentCount = participants.filter(({ kind }) => kind === "agent").length;
  const machineOf = ({ agent }: Participant) =>
    agent && otherMachine(environments, agent);

  const ending = (run: Run) => {
    const participant = people.get(run.participantId)!;
    const isActive = activeAgents([participant]).length > 0;
    return (
      <>
        <RunDetails
          threadId={threadId}
          run={run}
          approvals={approvals.filter(({ runId }) => runId === run.id)}
          machine={machineOf(participant)}
        />
        <RunOutcome
          threadId={threadId}
          run={run}
          name={participant.name}
          canRetry={isActive && !askedAgain.has(run.id)}
          ownChat={ownChatUrl(thread, participant.agent!)}
        />
      </>
    );
  };

  return timeline.map((entry, index) => {
    if (entry.kind === "run") {
      const { run } = entry;
      const { name, agent } = people.get(run.participantId)!;
      return (
        <MessageFrame key={run.id}>
          <MessageHeader
            name={name}
            adapterId={agent!.adapterId}
            time={run.finishedAt}
          >
            {run.automatic && <span>automatic turn</span>}
          </MessageHeader>
          {ending(run)}
        </MessageFrame>
      );
    }

    const { message, run, hiddenFrom } = entry;
    const { replyTo, native } = message;
    const author = people.get(message.authorId)!;
    // The human can also have written it in the agent's own client.
    const writtenAt = native ? people.get(native.participantId)! : author;
    const answered = replyTo && messagesById.get(replyTo.messageId);
    const above = timeline[index - 1];
    const isRightAbove =
      above?.kind === "message" && above.message === answered;
    const bids = bidsOn(message.id, allBids, people);
    return (
      <ThreadMessage
        key={message.id}
        threadId={threadId}
        message={message}
        author={author}
        machine={machineOf(writtenAt)}
        answers={
          answered && (!isRightAbove || replyTo.quote)
            ? { message: answered, author: people.get(answered.authorId)! }
            : undefined
        }
        askedAgents={
          author.kind === "human" && agentCount > 1
            ? askedAgents(message, people)
            : undefined
        }
        hiddenFrom={hiddenFrom}
        automatic={run?.automatic ?? false}
        onReply={onReply}
        onShare={onShare}
      >
        {run && ending(run)}
        {bids && (
          <p
            className="hint"
            role="note"
            title="How much each agent wants to speak, from 0 to 1"
          >
            {bids}
          </p>
        )}
      </ThreadMessage>
    );
  });
});

function askedAgents(
  { to, toAnybody, native }: Message,
  people: Map<string, Participant>,
): string {
  // A message written in the agent's own client went to that agent.
  const asked = native ? [native.participantId] : to;
  if (asked.length > 0)
    return `To ${asked.map((id) => people.get(id)!.name).join(", ")}`;
  return toAnybody ? "To any agent" : "Note";
}
