import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { outbox, type OutgoingMessage } from "../../api/outbox";
import { threadsApi } from "../../api/threads";
import type {
  Attachment,
  Message,
  MessageReply,
  Participant,
} from "../../contract";
import { useAction } from "../../hooks/useAction";
import type { AgentDirectory } from "../../hooks/useAgentDirectory";
import { useDraftText } from "../../hooks/useDraftText";
import type { ImagePicker } from "../../hooks/useImagePicker";
import { useOutbox } from "../../hooks/useOutbox";
import { useThread } from "../../hooks/useThread";
import { useThreadNotifications } from "../../hooks/useThreadNotifications";
import {
  goesOn,
  isReadingAlong,
  openQuestion,
} from "../../transforms/discussion";
import { mentionedIn, suggestRecipients } from "../../transforms/recipients";
import { activeAgents, liveRuns } from "../../transforms/threadTimeline";
import { findAgent, LOCAL_ANTIGRAVITY } from "../../utils/agents";
import { toFile } from "../../utils/imageAttachments";
import { messagePreview } from "../../utils/messagePreview";
import { newId } from "../../utils/newId";
import { ChatArea } from "../ChatArea";
import { ChatHeader } from "../ChatHeader";
import { IconAlertTriangle, IconPlus, IconUsers } from "../Icons";
import { AuthorLabel } from "./AuthorLabel";
import { DiscussionBar } from "./DiscussionBar";
import { InviteDialog } from "./InviteDialog";
import { OutgoingBubble } from "./OutgoingBubble";
import { ThreadComposer } from "./ThreadComposer";
import { ThreadDetails } from "./ThreadDetails";
import { Timeline } from "./Timeline";

interface Props {
  threadId: string;
  projectName?: string;
  directory: AgentDirectory;
  picker: ImagePicker;
  notificationsEnabled: boolean;
  /** Opens the invitation at once, for a chat that becomes a thread. */
  startsWithInvite?: boolean;
  onMenuToggle: () => void;
  /** The list of threads is out of date. */
  onChanged: () => void;
  onDeleted: () => void;
}

const NO_MESSAGES: Message[] = [];

/** One shared thread: what was said, who takes part, and a place to write. */
export function ThreadView({
  threadId,
  projectName,
  directory,
  picker,
  notificationsEnabled,
  startsWithInvite = false,
  onMenuToggle,
  onChanged,
  onDeleted,
}: Props) {
  const { state, problem, ended, loadOlder } = useThread(
    threadId,
    notificationsEnabled,
  );
  const messages = state?.messages ?? NO_MESSAGES;
  const outgoing = useOutbox(threadId, state);
  const { draftText, handleDraftChange } = useDraftText(threadId);
  const input = useRef<HTMLTextAreaElement>(null);
  const [dialog, setDialog] = useState<"invite" | "details" | null>(
    startsWithInvite ? "invite" : null,
  );
  const [reply, setReply] = useState<MessageReply>();
  /** Undefined while the suggestion is good enough. */
  const [chosen, setChosen] = useState<string[]>();
  /** Since the last message. */
  const [invited, setInvited] = useState<string>();
  const { problem: actionProblem, run: act } = useAction();
  useThreadNotifications(state, notificationsEnabled);

  const participants = state?.thread.participants;
  const agents = useMemo(
    () => activeAgents(participants ?? []),
    [participants],
  );
  const working = useMemo(() => liveRuns(state?.runs ?? {}), [state?.runs]);

  const status = [state?.thread.title, working.map((run) => run.status)].join();
  useEffect(() => {
    if (state) onChanged();
    // Only what the list of threads shows matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, onChanged]);

  const onReply = useCallback(({ id }: Message, quote?: string) => {
    setReply({ messageId: id, ...(quote ? { quote } : {}) });
    input.current?.focus();
  }, []);
  const onShare = useCallback(
    (participant: Participant, { id }: Message) =>
      void act(() => threadsApi.share(threadId, participant.id, [id])),
    [act, threadId],
  );

  if (!state || ended) {
    return (
      <>
        <ChatHeader
          title={state?.thread.title ?? "Thread"}
          projectName={projectName}
          onMenuToggle={onMenuToggle}
        />
        <div className="chat-area">
          <div className="chat-empty" role={problem ? "alert" : undefined}>
            {problem ? (
              <>
                <IconAlertTriangle size={48} />
                <div className="chat-empty-text chat-problem-text">
                  {problem}
                </div>
              </>
            ) : (
              <div className="loading-spinner" />
            )}
          </div>
        </div>
      </>
    );
  }

  const nameOf = (id: string) =>
    participants?.find((person) => person.id === id)?.name ?? "";
  const hasLeft = (id: string) =>
    participants?.some((person) => person.id === id && person.leftAt);
  const repliedTo = messages.find(({ id }) => id === reply?.messageId);
  const choice = chosen?.filter((id) => !hasLeft(id)) ?? [];
  // Nobody is a choice too, but only where the human can see it.
  const asksNobody = chosen?.length === 0 && agents.length > 1;
  const recipients =
    choice.length > 0 || asksNobody
      ? choice
      : suggestRecipients(draftText, agents, messages, {
          repliedTo,
          // It can be missing from the participants here.
          invited: invited && !hasLeft(invited) ? invited : undefined,
        });
  const { discussion } = state.thread;
  const isReading =
    working.length > 0 && working.every((run) => isReadingAlong(state, run));
  const withoutLevels = agents.filter(({ agent }) => {
    const found = findAgent(directory.environments, agent!);
    return found?.agent.capabilities.accessLevels === false;
  });
  const question = working.length === 0 ? openQuestion(state) : undefined;

  const write = (text: string) => {
    if (chosen) {
      const before = new Set([...chosen, ...mentionedIn(draftText, agents)]);
      const added = mentionedIn(text, agents).filter((id) => !before.has(id));
      if (added.length > 0) setChosen([...chosen, ...added]);
    }
    handleDraftChange(text);
  };
  const send = (images?: Attachment[]) => {
    void outbox.send(threadId, {
      clientMessageId: newId(),
      text: draftText,
      ...(images ? { images } : {}),
      to: recipients,
      ...(reply ? { replyTo: reply } : {}),
    });
    handleDraftChange("");
    picker.remove(picker.images);
    setReply(undefined);
    setChosen(undefined);
    setInvited(undefined);
  };
  const submit = async () => {
    if (picker.images.length === 0) return send();
    const images = await picker.prepare({ asPixels: true });
    if (images) send(images);
  };
  const edit = ({ request }: OutgoingMessage) => {
    const { clientMessageId, text, images = [], to, replyTo } = request;
    outbox.discard(threadId, clientMessageId);
    // The composer can contain the beginning of another message.
    handleDraftChange(
      [text, draftText].filter((part) => part.trim()).join("\n\n"),
    );
    picker.putBack(images.map(toFile));
    setReply(replyTo ?? reply);
    setChosen(to);
    input.current?.focus();
  };

  const warning = problem ?? actionProblem;
  return (
    <>
      <ChatHeader
        title={state.thread.title}
        projectName={projectName}
        onMenuToggle={onMenuToggle}
      >
        <button
          type="button"
          className="thread-participants"
          title="Participants and settings"
          onClick={() => setDialog("details")}
        >
          <IconUsers size={14} />
          {agents.map((agent) => (
            <AuthorLabel key={agent.id} participant={agent} />
          ))}
        </button>
        <button
          type="button"
          className="thread-btn"
          onClick={() => setDialog("invite")}
        >
          <IconPlus size={12} /> Invite
        </button>
      </ChatHeader>
      <ChatArea
        count={
          messages.length + Object.keys(state.runs).length + outgoing.length
        }
        hasMore={state.hasMoreMessages}
        loadOlder={loadOlder}
      >
        <Timeline
          state={state}
          environments={directory.environments}
          onReply={onReply}
          onShare={onShare}
        />
        {outgoing.map((message) => {
          const { request } = message;
          const { clientMessageId } = request;
          return (
            <OutgoingBubble
              key={clientMessageId}
              message={message}
              onSendAgain={() => void outbox.send(threadId, request)}
              // Pictures on their way out leave the composer as a whole.
              onEdit={picker.isPreparing ? undefined : () => edit(message)}
              onDiscard={() => outbox.discard(threadId, clientMessageId)}
            />
          );
        })}
      </ChatArea>
      {warning && (
        <div className="thread-notice" role="alert">
          {warning}
        </div>
      )}
      {agents.length > 1 && (
        <DiscussionBar
          threadId={threadId}
          discussion={discussion}
          openQuestion={
            question && {
              from: nameOf(question.from),
              to: nameOf(question.to),
            }
          }
          isWorking={working.length > 0 || goesOn(state)}
          listener={isReading ? nameOf(working[0].participantId) : undefined}
          withoutLevels={withoutLevels.map(({ name }) => name)}
          hasAntigravity={agents.some(
            ({ agent }) => agent!.adapterId === LOCAL_ANTIGRAVITY.adapterId,
          )}
        />
      )}
      <ThreadComposer
        inputRef={input}
        text={draftText}
        onTextChange={write}
        picker={picker}
        onSend={() => void submit()}
        placeholder={placeholderFor(agents)}
        agents={agents}
        recipients={recipients}
        onRecipientsChange={setChosen}
        isOpen={discussion?.open && discussion.status === "active"}
        reply={
          // A quote goes out even if its message is not on the page.
          reply && {
            author: repliedTo
              ? nameOf(repliedTo.authorId)
              : "An earlier message",
            preview:
              reply.quote ?? (repliedTo ? messagePreview(repliedTo) : ""),
          }
        }
        onCancelReply={() => setReply(undefined)}
        onStop={
          working.length > 0
            ? () =>
                void act(() =>
                  Promise.all(
                    working.map(({ id }) => threadsApi.cancelRun(threadId, id)),
                  ),
                )
            : undefined
        }
      />
      {dialog === "invite" && (
        <InviteDialog
          state={state}
          directory={directory}
          onLoadOlder={() => void act(loadOlder)}
          onInvited={(participant) => {
            setDialog(null);
            setInvited(participant.id);
            setChosen(undefined);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "details" && (
        <ThreadDetails
          thread={state.thread}
          environments={directory.environments}
          onInvite={() => setDialog("invite")}
          onDeleted={onDeleted}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

function placeholderFor(agents: Participant[]): string {
  if (agents.length === 0) {
    return "No agent is in this thread. Write a note, or invite one.";
  }
  return agents.length === 1
    ? `Ask ${agents[0].name}`
    : "Write a message. Use @name to choose who answers.";
}
