import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import {
  Routes,
  Route,
  useParams,
  useNavigate,
  useLocation,
} from "react-router-dom";
import { Sidebar } from "./components/Sidebar";
import { ChatHeader } from "./components/ChatHeader";
import { ChatPanel } from "./components/ChatPanel";
import { ChatInput } from "./components/ChatInput";
import { SettingsPanel } from "./components/SettingsPanel";
import { WorkspaceSelector } from "./components/WorkspaceSelector";
import { AgentSelect } from "./components/AgentSelect";
import { NewThread } from "./components/NewThread";
import { SessionOpener } from "./components/SessionOpener";
import { MoreAgentsHint } from "./components/MoreAgentsHint";
import { ShareChatButton } from "./components/ShareChatButton";
import { ThreadView } from "./components/thread/ThreadView";
import { IconFolder } from "./components/Icons";
import { useAgentDirectory } from "./hooks/useAgentDirectory";
import type { SearchResult } from "./hooks/useSearch";
import { useConversations } from "./hooks/useConversations";
import { usePolling } from "./hooks/usePolling";
import { useWorkspaces, slugFromUri } from "./hooks/useWorkspaces";
import { draftStore, useDraftText } from "./hooks/useDraftText";
import { useImagePicker } from "./hooks/useImagePicker";
import { useChatActions } from "./hooks/useChatActions";
import { useClientSettings } from "./hooks/useClientSettings";
import { api } from "./api/client";
import { outbox } from "./api/outbox";
import { agentsApi, threadsApi } from "./api/threads";
import { CONTRACT_VERSION } from "./contract";
import { toSidebarEntries, type SidebarEntry } from "./transforms/sidebarEntries";
import {
  agentLabel,
  findAgent,
  isSameAgent,
  LOCAL_ANTIGRAVITY,
  whyUnavailable,
} from "./utils/agents";
import { describeError } from "./utils/describeError";
import { isUnconfirmedOptimisticMessage } from "./utils/optimisticMessages";
import { threadUrl } from "./utils/threadUrl";
import type {
  AgentRef,
  ApprovalResponse,
  NativeSession,
  ThreadSummary,
} from "./contract";
import type { HealthResponse, MediaAttachment } from "./types";
import type { PlannerType } from "./components/ChatInput";

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<ChatView />} />
      <Route path="/:projectSlug/settings" element={<ChatView />} />
      <Route path="/:projectSlug" element={<ChatView />} />
      <Route path="/:projectSlug/:chatId" element={<ChatView />} />
      <Route
        path="/:projectSlug/session/:environmentId/:adapterId/:sessionId"
        element={<ChatView />}
      />
    </Routes>
  );
}

// ── Start page: goes on to the new-chat page of a project ──

/** The first Antigravity workspace, else the project that was used last. */
async function findProject(): Promise<string | undefined> {
  const attempts = [
    async () => {
      const first = (await api.getWorkspaces()).workspaceInfos?.[0];
      return first && slugFromUri(first.workspaceUri);
    },
    async () =>
      (await threadsApi.list()).threads.find(({ project }) => project)?.project
        ?.name,
    async () =>
      (await agentsApi.sessions()).sessions.find(({ project }) => project)
        ?.project?.name,
  ];
  for (const attempt of attempts) {
    // Without Antigravity or shared threads, one of them fails.
    const project = await attempt().catch(() => undefined);
    if (project) return project;
  }
  return undefined;
}

/**
 * Looks for a project while the page has none. The page does not wait for it:
 * agents can take seconds to list their sessions.
 */
function useStartPage(projectSlug: string | undefined) {
  const navigate = useNavigate();
  useEffect(() => {
    if (projectSlug) return;
    let hasLeft = false;
    void findProject().then((project) => {
      if (hasLeft) return;
      // ChatView handles the empty state, so always go there.
      navigate(`/${encodeURIComponent(project ?? "unknown")}`, {
        replace: true,
      });
    });
    return () => {
      hasLeft = true;
    };
  }, [projectSlug, navigate]);
}

// ── Main Chat View ──

function ChatView() {
  const { projectSlug, chatId, environmentId, adapterId, sessionId } =
    useParams<{
      projectSlug: string;
      chatId: string;
      environmentId: string;
      adapterId: string;
      sessionId: string;
    }>();
  const navigate = useNavigate();
  const location = useLocation();
  const isSettingsPage = location.pathname.endsWith("/settings");
  const threadId = chatId?.startsWith("th_") ? chatId : null;
  /** The open conversation with Antigravity. */
  const activeId = threadId ? null : (chatId ?? null);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 480);
  const isMobile = () => window.innerWidth <= 480;
  const { conversations, error, loading, refresh, optimisticRemove } = useConversations(15_000);
  const { data: health, refresh: refreshHealth } = usePolling<HealthResponse>(
    api.health,
    30_000,
  );

  // ── Hooks ──
  useStartPage(projectSlug);
  const { workspaces, currentWorkspaceUri, isLoaded } = useWorkspaces(
    conversations,
    projectSlug,
  );
  /** A new chat would not belong to the project that is about to appear. */
  const isFindingProject =
    !activeId &&
    !currentWorkspaceUri &&
    (loading || !isLoaded || (!projectSlug && workspaces.length > 0));
  const { draftText, handleDraftChange } = useDraftText(activeId);
  const picker = useImagePicker(chatId ?? null);
  const { settings, updateSettings } = useClientSettings();
  /** What the open chat would use for its next message. */
  const [chatModel, setChatModel] = useState<string>();

  const previousTargetApp = useRef(settings.targetApp);
  useEffect(() => {
    if (previousTargetApp.current === settings.targetApp) return;
    previousTargetApp.current = settings.targetApp;
    refresh();
    refreshHealth();
  }, [refresh, refreshHealth, settings.targetApp]);

  const activeConv = conversations.find((c) => c.id === activeId);
  const isRunning = activeConv?.summary.status === "CASCADE_RUN_STATUS_RUNNING";
  const connected = !!health && health.languageServers.length > 0;

  // ── Shared threads: only with a server that has them ──
  const hasThreads = health?.contractVersion === CONTRACT_VERSION;
  const directory = useAgentDirectory(hasThreads, workspaces);
  const { environments, sessions, threads, refresh: refreshThreads } = directory;
  const hasOtherAgents = environments.some(({ id: environmentId, agents }) =>
    agents.some(
      ({ adapterId }) =>
        !isSameAgent({ environmentId, adapterId }, LOCAL_ANTIGRAVITY),
    ),
  );
  /** Without it, the server has no conversations to load. */
  const hasAntigravity =
    !hasThreads || !!findAgent(environments, LOCAL_ANTIGRAVITY);
  const nameOf = useCallback(
    (session: NativeSession) => agentLabel(environments, session),
    [environments],
  );
  const entries = useMemo(
    () => toSidebarEntries({ conversations, threads, sessions, nameOf }),
    [conversations, threads, sessions, nameOf],
  );
  const threadOf = (conversationId: string) =>
    threads.find((thread) =>
      thread.sessions.some(
        (session) =>
          isSameAgent(session, LOCAL_ANTIGRAVITY) &&
          session.nativeSessionId === conversationId,
      ),
    );

  /** Whom the message is for that is being written. Another suggestion waits. */
  const [draftAgent, setDraftAgent] = useState<AgentRef>();
  const {
    optimisticMessages,
    confirmOptimisticMessages,
    leaveChat,
    stepsRefreshKey,
    hardRefreshKey,
    handleSend: doSend,
    handleStop,

    handleRevert: rawHandleRevert,
    handleDelete,
    chatUrl,
    triggerSoftRefresh,
  } = useChatActions({
    // Null would mean that the page for a new chat is open, with its messages.
    activeId: isSettingsPage ? "settings" : (chatId ?? sessionId ?? null),
    isTaken: !!draftAgent && !isSameAgent(draftAgent, LOCAL_ANTIGRAVITY),
    currentWorkspaceUri,
    projectSlug,
    refresh,
    conversations,
    optimisticRemove,
  });

  // Wire handleRevert to also update draft text
  const handleRevert = useCallback(
    async (stepIndex: number, draftContent?: string) => {
      await rawHandleRevert(stepIndex, draftContent);
      if (draftContent) {
        handleDraftChange(draftContent);
      }
    },
    [rawHandleRevert, handleDraftChange],
  );

  // ── Send: always grant file access ──
  const handleSend = useCallback(
    async (
      text: string,
      model: string | null,
      media?: MediaAttachment[],
      plannerType?: PlannerType,
    ) => {
      doSend(text, model, media, plannerType, true);
    },
    [doSend],
  );

  // ── Answer to a request of the agent ──
  const handleRespond = useCallback(
    async (approvalId: string, response: ApprovalResponse) => {
      if (!activeId) return;
      try {
        await api.respondToApproval(activeId, { approvalId, response });
        // WS activate signal (emitted by proxy) handles real-time push.
        // Soft refresh as insurance — non-destructive merge, no screen blank.
        triggerSoftRefresh();
        refresh();
      } catch (err) {
        console.error("Failed to answer the request:", err);
        triggerSoftRefresh(); // Somebody else can have closed the request.
        throw err; // Propagate so the card can restore its buttons
      }
    },
    [activeId, refresh, triggerSoftRefresh],
  );

  // ── Navigate helpers ──
  const projectUrl = `/${encodeURIComponent(projectSlug ?? "unknown")}`;
  /** The start page looks for a project when there is none yet. */
  const newChatUrl = projectUrl === "/unknown" ? "/" : projectUrl;
  const handleNew = useCallback(() => {
    leaveChat();
    navigate(newChatUrl);
    if (isMobile()) setSidebarOpen(false);
  }, [leaveChat, navigate, newChatUrl]);

  const urlOf = (target: SidebarEntry | SearchResult["target"]): string => {
    if (target.kind === "session") {
      const { environmentId, adapterId, nativeSessionId } = target.session!;
      return `${projectUrl}/session/${environmentId}/${adapterId}/${encodeURIComponent(nativeSessionId)}`;
    }
    const thread =
      target.kind === "thread"
        ? threads.find(({ id }) => id === target.id)
        : threadOf(target.id);
    if (thread) return threadUrl(thread);
    return target.kind === "thread"
      ? `${projectUrl}/${target.id}`
      : chatUrl(target.id);
  };
  const handleOpen = (target: SidebarEntry | SearchResult["target"]) => {
    leaveChat();
    navigate(urlOf(target));
    if (isMobile()) setSidebarOpen(false);
  };

  const showThread = useCallback(
    (thread: ThreadSummary) => {
      refreshThreads();
      navigate(threadUrl(thread), { replace: true });
    },
    [navigate, refreshThreads],
  );
  const handleDeletedThread = (id: string) => {
    outbox.clear(id);
    draftStore.delete(id);
    refreshThreads();
    if (id === threadId) navigate(newChatUrl, { replace: true });
  };

  const handleDeleteEntry = async ({ kind, id, title }: SidebarEntry) => {
    if (kind === "conversation") return handleDelete(id);
    const question = `Delete the thread "${title}"? The agents keep their own sessions.`;
    if (!window.confirm(question)) return;
    try {
      await threadsApi.remove(id);
      handleDeletedThread(id);
    } catch (err) {
      window.alert(`The thread was not deleted. ${describeError(err)}`);
    }
  };

  // The invitation opens once, not again after a reload or on the way back.
  const startsWithInvite = location.state?.invite === true;
  useEffect(() => {
    if (startsWithInvite) navigate(location.pathname, { replace: true });
  }, [startsWithInvite, navigate, location.pathname]);

  // ── Agent for a new chat ──
  const suggestedAgent = useMemo((): AgentRef => {
    const chosen = settings.newChatAgent;
    if (!hasThreads) return LOCAL_ANTIGRAVITY;
    // Until the list of agents is here, the choice counts as it is.
    const isKnown =
      environments.length === 0 || (chosen && findAgent(environments, chosen));
    if (chosen && isKnown) return chosen;

    const others = environments.flatMap((environment) =>
      environment.agents.map(({ adapterId }) => ({
        environmentId: environment.id,
        adapterId,
      })),
    );
    const agents = [LOCAL_ANTIGRAVITY, ...others].filter((ref) =>
      findAgent(environments, ref),
    );
    const isReady = (ref: AgentRef) => !whyUnavailable(environments, ref);
    // One that cannot be asked at least says why.
    return agents.find(isReady) ?? agents[0] ?? LOCAL_ANTIGRAVITY;
  }, [environments, hasThreads, settings.newChatAgent]);
  const newChatAgent =
    draftAgent ??
    // These are for Antigravity: on their way, or they did not arrive.
    (optimisticMessages.length > 0 ? LOCAL_ANTIGRAVITY : suggestedAgent);
  const isWriting = draftText !== "" || picker.images.length > 0;
  if (!chatId && isWriting !== !!draftAgent) {
    setDraftAgent(isWriting ? newChatAgent : undefined);
  }
  const handleAgentChange = (agent: AgentRef) => {
    if (draftAgent) setDraftAgent(agent);
    updateSettings({ newChatAgent: agent });
  };

  /** The session of another agent that is about to open as a thread. */
  const session = environmentId &&
    adapterId &&
    sessionId && { environmentId, adapterId, nativeSessionId: sessionId };
  const startsThread =
    !activeId && !session && !isSameAgent(newChatAgent, LOCAL_ANTIGRAVITY);

  // Header info
  const headerTitle = activeId
    ? (activeConv?.summary.summary ?? "Session")
    : session
      ? "Session"
      : "New Chat";
  const sharedThread = activeId ? threadOf(activeId) : undefined;

  // ── Mobile Swipe Gestures ──
  const touchStartX = useRef(0);
  const touchStartY = useRef(0);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
  }, []);

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      if (!isMobile()) return;
      const touchEndX = e.changedTouches[0].clientX;
      const touchEndY = e.changedTouches[0].clientY;

      const dx = touchEndX - touchStartX.current;
      const dy = touchEndY - touchStartY.current;

      // Must be primarily horizontal
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 40) {
        if (dx > 0 && touchStartX.current < 30) {
          // Swipe right from the far left edge → open
          setSidebarOpen(true);
        } else if (dx < 0 && sidebarOpen) {
          // Swipe left anywhere → close
          setSidebarOpen(false);
        }
      }
    },
    [sidebarOpen],
  );

  return (
    <div
      className="app-layout"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <Sidebar
        entries={entries}
        activeId={chatId ?? null}
        onOpen={handleOpen}
        onNew={handleNew}
        onDelete={(entry) => void handleDeleteEntry(entry)}
        onSettings={() => {
          navigate(`${projectUrl}/settings`);
          if (isMobile()) setSidebarOpen(false);
        }}
        nameOf={nameOf}
        problem={directory.problem}
        missing={directory.missing}
        loading={loading}
        error={hasAntigravity ? error : null}
        connected={connected || hasOtherAgents}
        isOpen={sidebarOpen}
        onToggle={() => setSidebarOpen((v) => !v)}
      />
      {/* Mobile backdrop: tap to close sidebar */}
      {sidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <div className="main-panel">
        {threadId ? (
          <ThreadView
            key={threadId}
            threadId={threadId}
            projectName={projectSlug}
            directory={directory}
            picker={picker}
            notificationsEnabled={settings.browserNotificationsEnabled}
            startsWithInvite={startsWithInvite}
            onMenuToggle={() => setSidebarOpen(true)}
            onChanged={refreshThreads}
            onDeleted={() => handleDeletedThread(threadId)}
          />
        ) : (
          <ChatHeader
            title={headerTitle}
            projectName={projectSlug ?? undefined}
            targetApp={
              // Only Antigravity comes as more than one app.
              session || startsThread ? undefined : settings.targetApp
            }
            onTargetAppChange={(app) => updateSettings({ targetApp: app })}
            onMenuToggle={() => setSidebarOpen(true)}
          >
            {sharedThread ? (
              <button
                type="button"
                className="thread-btn"
                onClick={() => navigate(threadUrl(sharedThread))}
              >
                Open thread
              </button>
            ) : (
              hasThreads &&
              activeConv && (
                <ShareChatButton
                  key={activeConv.id}
                  conversationId={activeConv.id}
                  model={chatModel}
                  isRunning={isRunning}
                  environments={environments}
                  onShared={(thread) => {
                    refreshThreads();
                    navigate(threadUrl(thread), { state: { invite: true } });
                  }}
                />
              )
            )}
          </ChatHeader>
        )}
        {threadId ? null : isSettingsPage ? (
          <SettingsPanel
            settings={settings}
            onUpdate={updateSettings}
            onBack={() => navigate(newChatUrl)}
            hasMachines={hasThreads}
          />
        ) : session ? (
          <SessionOpener session={session} onOpened={showThread} />
        ) : startsThread ? (
          <NewThread
            agent={newChatAgent}
            onAgentChange={handleAgentChange}
            projectName={projectSlug}
            directory={directory}
            draft={draftText}
            onDraftChange={handleDraftChange}
            picker={picker}
            onCreated={showThread}
          />
        ) : activeId ? (
          <ChatPanel
            key={`${activeId}:${settings.targetApp}`}
            cascadeId={activeId}
            targetApp={settings.targetApp}
            onRevert={handleRevert}
            onRespond={handleRespond}
            onConfirmOptimistic={confirmOptimisticMessages}
            optimisticMessages={optimisticMessages}
            refreshKey={stepsRefreshKey}
            hardRefreshKey={hardRefreshKey}
            totalStepCount={activeConv?.summary.stepCount}
            isConversationRunning={isRunning}
            browserNotificationsEnabled={settings.browserNotificationsEnabled}
            conversationTitle={headerTitle}
            onSidebarRefresh={refresh}
          />
        ) : (
          <div
            className="chat-area"
            onTouchMove={() => {
              const el = document.activeElement;
              if (
                el instanceof HTMLTextAreaElement ||
                el instanceof HTMLInputElement
              ) {
                el.blur();
              }
            }}
          >
            <div className="chat-area-inner">
              {optimisticMessages.map((msg, i) => (
                <div
                  key={msg.optimisticId ?? i}
                  className={`message ${msg.role}${isUnconfirmedOptimisticMessage(msg) ? " unconfirmed" : ""}`}
                >
                  <div className="chat-block message-body">
                    <p>{msg.content}</p>
                  </div>
                </div>
              ))}
              {optimisticMessages.some(isUnconfirmedOptimisticMessage) && (
                <div className="message assistant">
                  <div className="chat-block message-body">
                    <div className="typing-indicator">
                      <span />
                      <span />
                      <span />
                    </div>
                  </div>
                </div>
              )}
            </div>
            {optimisticMessages.length === 0 && (
              <div className="chat-empty">
                <div className="chat-empty-icon">
                  <svg
                    width="48"
                    height="48"
                    viewBox="0 0 24 24"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                  >
                    <defs>
                      <linearGradient
                        id="chatGrad"
                        x1="0%"
                        y1="0%"
                        x2="100%"
                        y2="100%"
                      >
                        <stop offset="0%" stopColor="var(--accent)" />
                        <stop offset="50%" stopColor="#a78bfa" />
                        <stop offset="100%" stopColor="#f472b6" />
                      </linearGradient>
                    </defs>
                    <path
                      d="M12 2C6.48 2 2 5.92 2 10.67c0 2.72 1.47 5.15 3.78 6.73L4.5 21.5l4.33-2.17c1.02.28 2.09.43 3.17.43 5.52 0 10-3.92 10-8.76S17.52 2 12 2z"
                      fill="url(#chatGrad)"
                      opacity="0.25"
                    />
                    <path
                      d="M12 2C6.48 2 2 5.92 2 10.67c0 2.72 1.47 5.15 3.78 6.73L4.5 21.5l4.33-2.17c1.02.28 2.09.43 3.17.43 5.52 0 10-3.92 10-8.76S17.52 2 12 2z"
                      stroke="url(#chatGrad)"
                      strokeWidth="1.5"
                      fill="none"
                    />
                  </svg>
                </div>
                <div className="chat-empty-text">Start a conversation</div>
                <div className="new-chat-choices">
                  {hasOtherAgents && (
                    <AgentSelect
                      environments={environments}
                      value={newChatAgent}
                      onChange={handleAgentChange}
                    />
                  )}
                  {workspaces.length > 0 ? (
                    <WorkspaceSelector
                      workspaces={workspaces}
                      selected={currentWorkspaceUri}
                      onSelect={(uri) => {
                        const slug = slugFromUri(uri);
                        navigate(`/${slug}`);
                      }}
                    />
                  ) : (
                    <div className="chat-empty-project">
                      <IconFolder size={13} /> {projectSlug ?? "Others"}
                    </div>
                  )}
                </div>
                {!connected && (
                  <div className="chat-problem-text">
                    {whyUnavailable(environments, LOCAL_ANTIGRAVITY)}
                    <MoreAgentsHint environments={environments} />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {!isSettingsPage && !threadId && !session && !startsThread && (
          <ChatInput
            onSend={handleSend}
            onStop={handleStop}
            isRunning={isRunning}
            disabled={!connected}
            isWaiting={isFindingProject}
            placeholder={
              hasOtherAgents && !activeId ? "Ask Antigravity" : undefined
            }
            draft={draftText}
            onDraftChange={handleDraftChange}
            picker={picker}
            defaultModel={settings.defaultModel}
            onModelNameChange={setChatModel}
            defaultPlannerType={settings.defaultPlannerType}
          />
        )}
      </div>
    </div>
  );
}
