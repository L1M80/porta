import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { api } from "../api/client";
import type { OutgoingMessage } from "../api/outbox";
import { chatOutbox, type ChatRequest } from "../api/outboxes";
import type { ApprovalResponse } from "../contract";
import { useAction } from "../hooks/useAction";
import { useChatNotifications } from "../hooks/useChatNotifications";
import { useDraft } from "../hooks/useDraft";
import type { ImagePicker } from "../hooks/useImagePicker";
import type { ModelChoice } from "../hooks/useModelChoice";
import { useOutbox } from "../hooks/useOutbox";
import { useTranscriptStream } from "../hooks/useTranscriptStream";
import { ACTIVITY, useWorkPanel } from "../hooks/useWorkPanel";
import {
  NEEDS_ANSWER,
  stateOfWork,
  THINKING,
  WRITING,
} from "../transforms/agentState";
import { newsOfChat } from "../transforms/chatNews";
import { toTurns, turnAt, type ChatTurn } from "../transforms/chatTurns";
import { itemsToMessages } from "../transforms/itemsToMessages";
import { UNTITLED } from "../transforms/sidebarEntries";
import type { ChatMessage, ConversationSummary } from "../types";
import { ANTIGRAVITY, LOCAL_ANTIGRAVITY } from "../utils/agents";
import { ChatActivity } from "./ChatActivity";
import type { ChatAreaHandle } from "./ChatArea";
import { ChatPanel } from "./ChatPanel";
import { Composer } from "./Composer";
import { ModelControls } from "./ModelSelect";
import { PageHeader } from "./PageHeader";
import { PageState } from "./ui/PageState";
import { Problem } from "./ui/Problem";
import { WorkLayout, type WorkTab } from "./WorkLayout";

interface Props {
  conversationId: string;
  /** Missing until Porta has listed the conversations. */
  summary?: ConversationSummary;
  /** The project in the address of the page. */
  project?: string;
  /** Antigravity runs. */
  isConnected: boolean;
  /** Why it cannot be asked, as soon as Porta knows. */
  unavailable?: string;
  /** Porta can ask more than Antigravity, so it matters who does something. */
  hasOthers: boolean;
  browserNotificationsEnabled: boolean;
  modelChoice: ModelChoice;
  text: string;
  onTextChange: (text: string) => void;
  picker: ImagePicker;
  onMenuToggle: () => void;
  /** The list of conversations is out of date. */
  onChanged: () => void;
  /** Buttons for the header. */
  children?: ReactNode;
}

/** A chat with Antigravity alone. */
export function ConversationPage({
  conversationId,
  summary,
  project,
  isConnected,
  unavailable,
  hasOthers,
  browserNotificationsEnabled,
  modelChoice,
  text,
  onTextChange,
  picker,
  onMenuToggle,
  onChanged,
  children,
}: Props) {
  const title = summary ? summary.summary || UNTITLED : "Session";
  const isListedAsRunning = summary?.status === "CASCADE_RUN_STATUS_RUNNING";
  const transcript = useTranscriptStream(
    conversationId,
    summary?.stepCount,
    onChanged,
    browserNotificationsEnabled,
  );
  const { items, offset, hasMore, loading, loadFailed, wsRunning } = transcript;
  const { refresh, hardRefresh } = transcript;

  const news = useMemo(
    () => (loading || loadFailed ? undefined : newsOfChat(items, title)),
    [items, loading, loadFailed, title],
  );
  useChatNotifications({
    id: conversationId,
    news,
    isRunning: wsRunning,
    isListedAsRunning,
    enabled: browserNotificationsEnabled,
  });

  const draft = useDraft(text, onTextChange, picker);
  const hasArrived = useMemo(() => {
    const arrived = new Set(
      items.map((item) => item.kind === "user_message" && item.clientMessageId),
    );
    return ({ request }: OutgoingMessage<ChatRequest, true>) =>
      arrived.has(request.clientMessageId);
  }, [items]);
  const outgoing = useOutbox(chatOutbox, conversationId, hasArrived);
  const accepted = outgoing.filter((message) => message.accepted).length;
  useEffect(() => {
    if (accepted === 0) return;
    refresh();
    onChanged();
  }, [accepted, refresh, onChanged]);
  // The chat has these by now, even if it did not show them in time.
  useEffect(() => {
    const settle = () =>
      chatOutbox.settle(conversationId, (message) => !!message.accepted);
    settle();
    return settle;
  }, [conversationId]);

  const isAsked = outgoing.some(({ problem }) => !problem);
  // It looks busy for a moment after its last words, and at rest while it waits
  // for an answer.
  const newest = isAsked ? THINKING : stateOfWork(items, WRITING);
  const isInTurn = wsRunning || isAsked || newest === NEEDS_ANSWER;
  const state = isInTurn ? newest : undefined;

  const turns = useMemo(
    () => toTurns(itemsToMessages(items, offset), hasMore),
    [items, offset, hasMore],
  );
  // A message on its way begins a turn that the chat does not have yet.
  const live = isInTurn && !isAsked ? turns.at(-1) : undefined;
  const area = useRef<ChatAreaHandle>(null);
  const work = useWorkPanel(area, () => {
    const first = live ?? turns.filter(({ steps }) => steps > 0).at(-1);
    return first && !isAsked ? String(first.start) : undefined;
  });
  const shownTurn =
    work.turn === undefined
      ? undefined
      : (turnAt(turns, Number(work.turn)) ?? turns[0]);
  const showTurn = ({ start }: ChatTurn) => work.showTurn(String(start));
  /** The conversation stays in its place, although it gets them as well. */
  const loadOlder = useCallback(
    async () => (await area.current?.loadOlder()) ?? 0,
    [],
  );

  const { problem: actionProblem, run: act } = useAction();

  const deliver = (request: ChatRequest) =>
    void chatOutbox.send(conversationId, request);
  const send = () =>
    draft.send((message) =>
      deliver({
        ...message,
        model: modelChoice.model,
        plannerType: modelChoice.mode,
      }),
    );
  const stop = () =>
    void act(async () => {
      await api.stop(conversationId);
      refresh();
      onChanged();
    });
  const { putBack } = draft;
  const revert = useCallback(
    ({ stepIndex, role, content, attachments }: ChatMessage) =>
      void act(async () => {
        // The step before it becomes the last one.
        await api.revert(conversationId, Math.max(0, stepIndex - 1));
        if (role === "user") putBack({ text: content, images: attachments });
        hardRefresh();
        onChanged();
      }),
    [act, conversationId, putBack, hardRefresh, onChanged],
  );
  const respond = useCallback(
    async (approvalId: string, response: ApprovalResponse) => {
      try {
        await api.respondToApproval(conversationId, { approvalId, response });
        onChanged();
      } finally {
        refresh(); // Somebody else can have closed the request.
      }
    },
    [conversationId, onChanged, refresh],
  );

  /** As long as there is nothing to read, the page itself says it. */
  const isEmpty = items.length === 0 && outgoing.length === 0;
  const problem =
    unavailable ?? (isEmpty ? undefined : transcript.problem) ?? actionProblem;
  const activity: WorkTab = {
    id: ACTIVITY,
    label: "Activity",
    content:
      work.turn !== undefined && shownTurn ? (
        <ChatActivity
          turns={turns}
          turn={shownTurn}
          id={work.turn}
          onShowTurn={showTurn}
          live={live}
          state={state}
          isRunning={wsRunning}
          loadOlder={loadOlder}
        />
      ) : loading ? (
        <PageState kind="loading" />
      ) : (
        <PageState kind="empty" text="No activity yet" />
      ),
  };
  return (
    <WorkLayout work={work} tabs={[activity]}>
      <PageHeader
        title={title}
        agents={
          hasOthers
            ? [
                {
                  ...LOCAL_ANTIGRAVITY,
                  id: "self",
                  name: ANTIGRAVITY,
                  state,
                },
              ]
            : undefined
        }
        project={project}
        work={work}
        onMenuToggle={onMenuToggle}
      >
        {children}
      </PageHeader>
      <ChatPanel
        ref={area}
        transcript={transcript}
        turns={turns}
        live={live}
        state={state}
        shownTurn={shownTurn}
        onShowTurn={showTurn}
        outgoing={outgoing}
        onSendAgain={deliver}
        onEdit={picker.isPreparing ? undefined : putBack}
        onDiscard={({ clientMessageId }) =>
          chatOutbox.discard(conversationId, clientMessageId)
        }
        onRevert={revert}
        onRespond={respond}
      />
      <Composer
        draft={draft}
        onSend={send}
        onStop={wsRunning || isListedAsRunning ? stop : undefined}
        disabled={!isConnected}
        above={problem && <Problem>{problem}</Problem>}
      >
        <ModelControls choice={modelChoice} />
      </Composer>
    </WorkLayout>
  );
}
