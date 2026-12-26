import {
  startTransition,
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { draftStore } from "./useDraftText";
import { slugFromUri } from "./useWorkspaces";
import type { ChatMessage, MediaAttachment } from "../types";
import type { PlannerType } from "../components/ChatInput";
import { DEFAULT_MODEL } from "../constants";

interface UseChatActionsArgs {
  /** Null while the page for a new chat is open. */
  activeId: string | null;
  /** Somebody is writing to another agent on that page. */
  isTaken?: boolean;
  currentWorkspaceUri: string | undefined;
  projectSlug: string | undefined;
  refresh: () => void;
  conversations: {
    id: string;
    summary: {
      stepCount?: number;
      workspaces?: { workspaceFolderAbsoluteUri?: string }[];
    };
  }[];
  optimisticRemove?: (id: string) => void;
}

/** Stands for the chat of a first message that no page shows at the moment. */
const ASIDE = "aside";

/** A message that Antigravity may not have yet, or why it did not get it. */
interface LocalMessage extends ChatMessage {
  /** The chat it was written in. Null while the chat is still to be created. */
  chatId: string | null;
  /** Antigravity has it. The chat shows it as soon as it is loaded again. */
  isAccepted?: boolean;
}

interface UseChatActionsResult {
  /** Only those of the open chat. */
  optimisticMessages: ChatMessage[];
  confirmOptimisticMessages: (ids: string[]) => void;
  /** Call it when the reader picks a chat, which can be the open one. */
  leaveChat: () => void;
  stepsRefreshKey: number;
  hardRefreshKey: number;
  handleSend: (
    text: string,
    model: string | null,
    media?: MediaAttachment[],
    plannerType?: PlannerType,
    granted?: boolean,
  ) => Promise<void>;
  handleStop: () => Promise<void>;

  handleRevert: (stepIndex: number, draftContent?: string) => Promise<void>;
  handleDelete: (id: string) => Promise<void>;
  chatUrl: (convId: string) => string;
  /** Trigger a non-destructive re-fetch (e.g. after an approval). */
  triggerSoftRefresh: () => void;
}

/**
 * All chat mutation actions: send, stop, revert, delete.
 * Also manages optimistic messages and confirmation state.
 */
export function useChatActions({
  activeId,
  isTaken = false,
  currentWorkspaceUri,
  projectSlug,
  refresh,
  conversations,
  optimisticRemove,
}: UseChatActionsArgs): UseChatActionsResult {
  const navigate = useNavigate();

  const [localMessages, setLocalMessages] = useState<LocalMessage[]>([]);
  const optimisticMessages = useMemo(
    () => localMessages.filter(({ chatId }) => chatId === activeId),
    [localMessages, activeId],
  );
  const [stepsRefreshKey, setStepsRefreshKey] = useState(0);
  const [hardRefreshKey, setHardRefreshKey] = useState(0);

  /**
   * Keeps what is on its way, and the failures that nobody has seen yet. A
   * message that still waits for its chat makes room for the next new one.
   */
  const leaveChat = useCallback(() => {
    setLocalMessages((prev) =>
      prev
        .filter(
          ({ chatId, isAccepted, optimisticState }) =>
            !isAccepted &&
            (chatId !== activeId || optimisticState === "unconfirmed"),
        )
        .map((msg) => (msg.chatId === null ? { ...msg, chatId: ASIDE } : msg)),
    );
  }, [activeId]);

  // There are more ways out, such as the Back button. The chat shows what has
  // arrived once it is loaded again. What still waits for its chat, or has
  // failed, is shown at the next visit to the page for a new chat, unless
  // somebody is writing to another agent there.
  const showAside = useEffectEvent(() => {
    if (activeId !== null || isTaken) return;
    setLocalMessages((prev) =>
      prev.map((msg) =>
        msg.chatId === ASIDE ? { ...msg, chatId: null } : msg,
      ),
    );
  });
  useLayoutEffect(() => {
    showAside();
    return () =>
      setLocalMessages((prev) =>
        prev
          .filter(({ isAccepted }) => !isAccepted)
          .map((msg) =>
            msg.chatId === null ? { ...msg, chatId: ASIDE } : msg,
          ),
      );
  }, [activeId]);

  const confirmOptimisticMessages = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    const confirmedIds = new Set(ids);
    setLocalMessages((prev) => {
      const next = prev.filter(
        (msg) =>
          !(
            msg.role === "user" &&
            msg.optimisticId &&
            confirmedIds.has(msg.optimisticId)
          ),
      );
      // The IDs come with every render. A new list would lead to the next one.
      return next.length === prev.length ? prev : next;
    });
  }, []);

  // Build a chat URL for the given conversation ID
  const chatUrl = useCallback(
    (convId: string): string => {
      const conv = conversations.find((c) => c.id === convId);
      const ws = conv?.summary.workspaces?.[0];
      const uri = ws?.workspaceFolderAbsoluteUri;
      const slug = uri ? slugFromUri(uri) : (projectSlug ?? "unknown");
      return `/${slug}/${convId}`;
    },
    [conversations, projectSlug],
  );

  const handleSend = useCallback(
    async (
      text: string,
      model: string | null,
      media?: MediaAttachment[],
      plannerType?: PlannerType,
      granted = false,
    ) => {
      const trimmed = text.trim();
      if (!trimmed && (!media || media.length === 0)) return;

      const optimisticId =
        globalThis.crypto?.randomUUID?.() ??
        `optimistic-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const optimistic: LocalMessage = {
        chatId: activeId,
        role: "user",
        content: trimmed,
        stepIndex: -1,
        optimisticId,
        optimisticState: "unconfirmed",
        attachments: media?.map(({ mimeType, inlineData }) => ({
          mimeType,
          data: inlineData,
        })),
      };
      const update = (change: Partial<LocalMessage>) =>
        setLocalMessages((prev) =>
          prev.map((msg) =>
            msg.optimisticId === optimisticId ? { ...msg, ...change } : msg,
          ),
        );
      setLocalMessages((prev) => [...prev, optimistic]);

      let cascadeId = activeId;
      try {
        // Lazy session creation: create on first message
        if (!cascadeId) {
          const result = await api.startConversation(
            currentWorkspaceUri || undefined,
            granted,
          );
          const chatId = result.cascadeId;
          cascadeId = chatId;
          // The router navigates in a transition too, so both show up together.
          startTransition(() => {
            leaveChat();
            update({ chatId });
          });
          navigate(`/${projectSlug ?? "unknown"}/${cascadeId}`, {
            replace: true,
          });
        }

        await api.sendMessage(
          cascadeId,
          [{ type: "text", text: trimmed || " " }],
          optimisticId,
          model ?? undefined,
          media && media.length > 0 ? media : undefined,
          plannerType,
          granted,
        );
        update({ isAccepted: true });
        draftStore.delete(cascadeId);
        setStepsRefreshKey((k) => k + 1);
        refresh();
      } catch (err) {
        console.error("Failed to send message:", err);
        update({ optimisticState: "failed" });
        setLocalMessages((prev) => {
          const sent = prev.find((msg) => msg.optimisticId === optimisticId);
          const errorMsg: LocalMessage = {
            chatId: sent?.chatId === ASIDE ? ASIDE : cascadeId,
            role: "system",
            content: `Failed to send: ${err instanceof Error ? err.message : "Unknown error"}`,
            stepIndex: -2,
            icon: "alert",
          };
          return [...prev, errorMsg];
        });
      }
    },
    [activeId, refresh, currentWorkspaceUri, projectSlug, navigate, leaveChat],
  );

  const handleStop = useCallback(async () => {
    if (!activeId) return;
    try {
      await api.stop(activeId);
      setHardRefreshKey((k) => k + 1);
      refresh();
    } catch (err) {
      console.error("Failed to stop:", err);
    }
  }, [activeId, refresh]);

  const handleRevert = useCallback(
    async (stepIndex: number, draftContent?: string) => {
      if (!activeId) return;
      try {
        const targetStep = Math.max(0, stepIndex - 1);
        await api.revert(activeId, targetStep, DEFAULT_MODEL);
        refresh();
        setHardRefreshKey((k) => k + 1);
        // Draft text restoration is handled by the caller
        if (draftContent) {
          draftStore.set(activeId, draftContent);
        }
      } catch (err) {
        console.error("Failed to revert:", err);
      }
    },
    [activeId, refresh],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      try {
        await api.deleteConversation(id);
        optimisticRemove?.(id);
        if (activeId === id) {
          navigate(`/${projectSlug ?? "unknown"}`);
        }
        refresh();
      } catch (err) {
        console.error("Failed to delete:", err);
      }
    },
    [activeId, refresh, navigate, projectSlug, optimisticRemove],
  );

  const triggerSoftRefresh = useCallback(() => {
    setStepsRefreshKey((k) => k + 1);
  }, []);

  return {
    optimisticMessages,
    confirmOptimisticMessages,
    leaveChat,
    stepsRefreshKey,
    hardRefreshKey,
    handleSend,
    handleStop,
    handleRevert,
    handleDelete,
    chatUrl,
    triggerSoftRefresh,
  };
}
