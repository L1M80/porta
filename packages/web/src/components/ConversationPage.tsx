import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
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
import {
  NEEDS_ANSWER,
  stateOfWork,
  STOPPING,
  THINKING,
  WRITING,
} from "../transforms/agentState";
import { UNTITLED } from "../transforms/sidebarEntries";
import type { ChatMessage, ConversationSummary } from "../types";
import { ANTIGRAVITY, LOCAL_ANTIGRAVITY } from "../utils/agents";
import { ChatPanel } from "./ChatPanel";
import { Composer } from "./Composer";
import { ModelControls } from "./ModelSelect";
import { PageHeader } from "./PageHeader";
import { ConfirmDialog } from "./ui/Dialog";
import { Problem } from "./ui/Problem";

/** How long Antigravity has to stop before it is asked once more. */
const STOP_AGAIN_MS = 1000;

interface Props {
  conversationId: string;
  /** Missing until Porta has listed the conversations. */
  summary?: ConversationSummary;
  /** The project in the address of the page. */
  project?: string;
  /** Why Antigravity cannot be asked. */
  unavailable?: string;
  modelChoice: ModelChoice;
  text: string;
  onTextChange: (text: string) => void;
  picker: ImagePicker;
  notificationsEnabled: boolean;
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
  unavailable,
  modelChoice,
  text,
  onTextChange,
  picker,
  notificationsEnabled,
  onMenuToggle,
  onChanged,
  children,
}: Props) {
  const title = summary?.summary || UNTITLED;
  const isListedAsRunning = summary?.status === "CASCADE_RUN_STATUS_RUNNING";
  const transcript = useTranscriptStream(
    conversationId,
    summary?.stepCount,
    onChanged,
    notificationsEnabled,
  );
  const { items, loading, wsRunning, refresh, hardRefresh } = transcript;
  useChatNotifications({
    cascadeId: conversationId,
    items,
    loading,
    wsRunning,
    isConversationRunning: isListedAsRunning,
    enabled: notificationsEnabled,
    conversationTitle: title,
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
  const isWorking = wsRunning || isAsked;
  const [stopping, setStopping] = useState(false);
  if (stopping && !isWorking) setStopping(false);
  // Antigravity can miss the first request while it starts.
  useEffect(() => {
    if (!stopping) return;
    const stopAgain = () => void api.stop(conversationId).catch(() => {});
    const timer = setInterval(stopAgain, STOP_AGAIN_MS);
    return () => clearInterval(timer);
  }, [stopping, conversationId]);

  // It looks busy for a moment after its last words, and at rest while it waits
  // for an answer.
  const work = isAsked ? THINKING : stateOfWork(items, WRITING);
  const isInTurn = isWorking || work === NEEDS_ANSWER;
  const state = isInTurn ? (stopping ? STOPPING : work) : undefined;

  const { problem: actionProblem, run: act } = useAction();
  const [reverting, setReverting] = useState<ChatMessage>();

  const deliver = (request: ChatRequest) => {
    // What begins now is not to be stopped.
    setStopping(false);
    void chatOutbox.send(conversationId, request);
  };
  const send = () =>
    draft.send((message) =>
      deliver({
        ...message,
        model: modelChoice.model,
        plannerType: modelChoice.mode,
      }),
    );
  const stop = async () => {
    setStopping(true);
    const stopped = await act(() => api.stop(conversationId));
    if (!stopped) return setStopping(false);
    refresh();
    onChanged();
  };
  const revert = async ({
    stepIndex,
    role,
    content,
    attachments,
  }: ChatMessage) => {
    // The step before it becomes the last one.
    await api.revert(conversationId, stepIndex - 1);
    // As long as the window is open, nothing else can have the focus.
    flushSync(() => setReverting(undefined));
    if (role === "user") draft.putBack({ text: content, images: attachments });
    hardRefresh();
    onChanged();
  };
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
  return (
    <>
      <PageHeader
        title={title}
        agents={[
          { ...LOCAL_ANTIGRAVITY, id: "self", name: ANTIGRAVITY, state },
        ]}
        project={project}
        onMenuToggle={onMenuToggle}
      >
        {children}
      </PageHeader>
      <ChatPanel
        transcript={transcript}
        state={state}
        outgoing={outgoing}
        onSendAgain={deliver}
        onEdit={picker.isPreparing ? undefined : draft.putBack}
        onDiscard={({ clientMessageId }) =>
          chatOutbox.discard(conversationId, clientMessageId)
        }
        onRevert={setReverting}
        onRespond={respond}
      />
      <Composer
        draft={draft}
        onSend={send}
        onStop={
          (wsRunning || isListedAsRunning) && !stopping
            ? () => void stop()
            : undefined
        }
        disabled={!!unavailable}
        placeholder={`Ask ${ANTIGRAVITY}`}
        above={problem && <Problem>{problem}</Problem>}
      >
        <ModelControls choice={modelChoice} />
      </Composer>
      {reverting && (
        <ConfirmDialog
          question="Go back to before this message?"
          action="Revert"
          onConfirm={() => revert(reverting)}
          onClose={() => setReverting(undefined)}
        >
          The message and everything after it will be gone. {ANTIGRAVITY} also
          puts back the files that it has changed since.
        </ConfirmDialog>
      )}
    </>
  );
}
