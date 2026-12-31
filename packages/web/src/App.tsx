import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import {
  Navigate,
  Routes,
  Route,
  useParams,
  useNavigate,
  useLocation,
} from "react-router-dom";
import { Sidebar } from "./components/Sidebar";
import { AddProjectDialog } from "./components/AddProjectDialog";
import { ConversationPage } from "./components/ConversationPage";
import { NewChatPage, type NewChatChoice } from "./components/NewChatPage";
import { PageHeader } from "./components/PageHeader";
import { PanelDivider } from "./components/PanelDivider";
import { SearchModal } from "./components/SearchModal";
import { SessionOpener } from "./components/SessionOpener";
import { SettingsPanel } from "./components/SettingsPanel";
import { ShareChatButton } from "./components/ShareChatButton";
import { ThreadView } from "./components/thread/ThreadView";
import { ConfirmDialog } from "./components/ui/Dialog";
import { useAction } from "./hooks/useAction";
import { addressStore } from "./hooks/useAddress";
import { useAgentDirectory } from "./hooks/useAgentDirectory";
import { useConversations } from "./hooks/useConversations";
import { usePolling } from "./hooks/usePolling";
import { isMobile, useViewport } from "./hooks/useViewport";
import { useWorkspaces, slugFromUri } from "./hooks/useWorkspaces";
import { draftStore, placeStore, useDraftText } from "./hooks/useDraftText";
import { useImagePicker } from "./hooks/useImagePicker";
import { useClientSettings } from "./hooks/useClientSettings";
import { useModelChoice } from "./hooks/useModelChoice";
import { useNotificationClicks } from "./hooks/useNotificationClicks";
import { api, ContractMismatchError } from "./api/client";
import {
  chatOutbox,
  NEW_CHAT,
  threadOutbox,
  type StartedChat,
} from "./api/outboxes";
import { agentsApi, projectsApi, threadsApi } from "./api/threads";
import { CONTRACT_VERSION } from "./contract";
import {
  localThreadPath,
  newChatPath,
  projectAt,
} from "./transforms/projectFolders";
import {
  findEntry,
  toSidebarEntries,
  type SidebarEntry,
} from "./transforms/sidebarEntries";
import {
  agentLabel,
  canAskOthers,
  findAgent,
  hasOtherAgents,
  LOCAL_ANTIGRAVITY,
  sessionKey,
  whyUnavailable,
} from "./utils/agents";
import { isPhone } from "./utils/isPhone";
import { retryPause } from "./utils/retry";
import { threadUrl } from "./utils/threadUrl";
import type { FolderProject, NativeSession, ThreadSummary } from "./contract";
import type { HealthResponse } from "./types";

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
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

// ── Start page: goes on to the new-chat page of a project ──

/**
 * The first Antigravity workspace, else the project that was used last. Rejects
 * when there is none, but not every question got an answer.
 */
async function findProject(): Promise<string | undefined> {
  const attempts = [
    async () => {
      const first = (await api.getWorkspaces()).workspaceInfos?.[0];
      return first && newChatPath(slugFromUri(first.workspaceUri));
    },
    async () => {
      const { threads, projects } = await threadsApi.list();
      const recent = threads.find(({ project }) => project);
      const folder = recent
        ? projectAt(projects, localThreadPath(recent))
        : projects?.[0];
      if (folder) return newChatPath(folder.name, folder.id);
      return recent?.project && newChatPath(recent.project.name);
    },
    async () => {
      const { sessions } = await agentsApi.sessions();
      const project = sessions.find((one) => one.project)?.project;
      return project && newChatPath(project.name);
    },
  ];
  let failure: unknown;
  for (const attempt of attempts) {
    try {
      const project = await attempt();
      if (project) return project;
    } catch (err) {
      // Without Antigravity or shared threads, there is nothing to ask for.
      if (!(err instanceof ContractMismatchError)) failure = err;
    }
  }
  if (failure) throw failure;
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
    let timer: ReturnType<typeof setTimeout>;
    const look = async (failedBefore = 0) => {
      try {
        const project = await findProject();
        if (hasLeft) return;
        // ChatView handles the empty state, so always go there.
        navigate(project ?? "/unknown", { replace: true });
      } catch {
        if (hasLeft) return;
        timer = setTimeout(
          () => void look(failedBefore + 1),
          retryPause(failedBefore),
        );
      }
    };
    void look();
    return () => {
      hasLeft = true;
      clearTimeout(timer);
    };
  }, [projectSlug, navigate]);
}

// ── Main Chat View ──

type Deletable = Pick<SidebarEntry, "kind" | "id" | "title">;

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
  const isSettingsPage = /^\/[^/]+\/settings\/?$/.test(location.pathname);
  const folderId =
    new URLSearchParams(location.search).get("folder") ?? undefined;
  const threadId = chatId?.startsWith("th_") ? chatId : null;
  /** The open conversation with Antigravity. */
  const activeId = threadId ? null : (chatId ?? null);
  const [sidebarOpen, setSidebarOpen] = useState(() => !isMobile());
  const mobile = useViewport(isMobile);
  const [isSearching, setSearching] = useState(false);
  const [addingProject, setAddingProject] = useState(false);
  const [removingProject, setRemovingProject] = useState<FolderProject>();
  const [movingDraft, setMovingDraft] = useState<FolderProject>();
  const { conversations, error, loading, refresh, optimisticRemove } =
    useConversations(15_000);
  const { data: health, error: healthError } = usePolling<HealthResponse>(
    api.health,
    30_000,
  );

  const connected = !!health && health.languageServers.length > 0;

  // ── Hooks ──
  useStartPage(projectSlug);
  const { workspaces, currentWorkspaceUri, isLoaded } = useWorkspaces(
    conversations,
    projectSlug,
    connected,
  );
  /** A new chat would not belong to the project that is about to appear. */
  const isFindingProject =
    !currentWorkspaceUri &&
    (loading || !isLoaded || (!projectSlug && workspaces.length > 0));
  const { draftText, handleDraftChange } = useDraftText(activeId);
  const picker = useImagePicker(chatId ?? null);
  const { settings, updateSettings } = useClientSettings();
  /** The server sends the notifications to phones. */
  const browserNotificationsEnabled =
    settings.browserNotificationsEnabled && !isPhone();
  const modelChoice = useModelChoice(settings, connected, isSettingsPage);

  // ── Shared threads: only with a server that has them ──
  const hasThreads = health?.contractVersion === CONTRACT_VERSION;
  const directory = useAgentDirectory(hasThreads, workspaces);
  const {
    environments,
    sessions,
    threads,
    refresh: refreshThreads,
  } = directory;
  /** Without it, the server has no conversations to load. */
  const hasAntigravity =
    !hasThreads || !!findAgent(environments, LOCAL_ANTIGRAVITY);
  const antigravityProblem =
    !health || connected
      ? undefined
      : (whyUnavailable(environments, LOCAL_ANTIGRAVITY) ??
        "Antigravity is not running.");
  /** Nobody can tell before the server has named its agents. */
  const nobodyRuns =
    !!health &&
    !connected &&
    (!hasThreads || environments.length > 0) &&
    !canAskOthers(environments);
  const nameOf = useCallback(
    (session: NativeSession) => agentLabel(environments, session),
    [environments],
  );
  const entries = useMemo(
    () => toSidebarEntries({ conversations, threads, sessions, nameOf }),
    [conversations, threads, sessions, nameOf],
  );
  /** Porta can ask more than Antigravity, so it matters who does something. */
  const hasOthers = hasOtherAgents(environments);
  /** Why the list is empty. What explains the most comes first. */
  const problem =
    healthError ??
    (hasAntigravity ? error : null) ??
    (nobodyRuns ? "No agent is running." : undefined);
  /** What is open, as the list has it: a chat can go on in a thread. */
  const listed = chatId
    ? findEntry(
        entries,
        threadId ??
          sessionKey({ ...LOCAL_ANTIGRAVITY, nativeSessionId: chatId }),
      )
    : undefined;

  // ── Navigate helpers ──
  const project = projectSlug === "unknown" ? undefined : projectSlug;
  /** An address can name the project that was open before. */
  const openProject = listed ? listed.project : project;
  const projectUrl = newChatPath(projectSlug ?? "unknown");
  const listedFolder = projectAt(directory.projects, listed?.localPath);
  const currentFolderId = listedFolder?.id ?? folderId;
  const currentName = listedFolder?.name ?? projectSlug ?? "unknown";
  /** The start page stays until it knows a project. */
  const newChatUrl = projectSlug
    ? newChatPath(currentName, currentFolderId)
    : "/";
  /** Each new chat begins on a page of its own. */
  const [newChatCount, setNewChatCount] = useState(0);
  const [newChatChoice, setNewChatChoice] = useState<NewChatChoice>(
    placeStore.get,
  );
  useEffect(() => {
    if (!chatId && !sessionId && !isSettingsPage)
      placeStore.set(newChatChoice, !!draftText.trim());
  }, [chatId, sessionId, isSettingsPage, draftText, newChatChoice]);
  const goTo = (url: string) => {
    navigate(url);
    if (isMobile()) setSidebarOpen(false);
  };
  const hasNewDraft = () => !!draftStore.get(NEW_CHAT) || picker.hasForNewChat;
  const draftFolder =
    newChatChoice.folder?.on === "local"
      ? projectAt(directory.projects, newChatChoice.folder.path)
      : undefined;
  const handleNew = () => {
    setNewChatCount((count) => count + 1);
    // What is being written stays with those that it is for.
    if (!hasNewDraft()) {
      setNewChatChoice({});
      if (
        folderId &&
        directory.projects &&
        !directory.projects.some((one) => one.id === folderId)
      )
        return goTo("/");
    } else if (draftFolder || (currentFolderId && newChatChoice.folder)) {
      return goTo(
        newChatPath(
          draftFolder?.name ?? newChatChoice.folder?.project ?? "unknown",
          draftFolder?.id,
        ),
      );
    }
    goTo(newChatUrl);
  };
  const startIn = (folder: FolderProject) => {
    setNewChatCount((count) => count + 1);
    // A moved draft may leave this page again before the next keystroke.
    // Keep the destination, not the previous agent or its permissions.
    setNewChatChoice({
      folder: { path: folder.path, on: "local", project: folder.name },
    });
    goTo(newChatPath(folder.name, folder.id));
  };
  const openProjectFolder = (folder: FolderProject) => {
    if (!hasNewDraft()) startIn(folder);
    else if (draftFolder?.id === folder.id)
      goTo(newChatPath(folder.name, folder.id));
    else setMovingDraft(folder);
  };

  const chatUrl = (id: string): string => {
    const { summary } = conversations.find((one) => one.id === id) ?? {};
    const uri = summary?.workspaces?.[0]?.workspaceFolderAbsoluteUri;
    return uri
      ? `/${encodeURIComponent(slugFromUri(uri))}/${id}`
      : `${projectUrl}/${id}`;
  };
  const urlOf = ({ kind, id, session }: SidebarEntry): string => {
    if (kind === "session") {
      const { environmentId, adapterId, nativeSessionId } = session!;
      return `${projectUrl}/session/${environmentId}/${adapterId}/${encodeURIComponent(nativeSessionId)}`;
    }
    if (kind === "conversation") return chatUrl(id);
    const thread = threads.find((one) => one.id === id);
    return thread ? threadUrl(thread) : `${projectUrl}/${id}`;
  };
  const openEntry = (entry: SidebarEntry) => goTo(urlOf(entry));

  const showThread = useCallback(
    (thread: ThreadSummary) => {
      refreshThreads();
      navigate(threadUrl(thread), { replace: true });
    },
    [navigate, refreshThreads],
  );
  /** What the human is writing goes along to the chat that opens. */
  const moveDraft = (id: string, text: string) => {
    draftStore.set(id, text);
    handleDraftChange("");
    picker.moveTo(id);
  };
  const handleStarted = (
    { id, url }: StartedChat,
    text?: string,
    isForNext?: boolean,
  ) => {
    refresh();
    refreshThreads();
    if (text === undefined) {
      // The sender left while the chat started. Do not navigate back or
      // overwrite a choice they have since made for a different chat.
      if (!isForNext && !draftStore.get(NEW_CHAT))
        setNewChatChoice((current) =>
          current === newChatChoice ? {} : current,
        );
      return;
    }
    if (!isForNext) {
      moveDraft(id, text);
      setNewChatChoice({});
    }
    navigate(url, { replace: true });
  };

  // ── Delete ──
  const { problem: deleteProblem, run: act } = useAction();
  /** A thread that is about to be deleted. */
  const [deleting, setDeleting] = useState<Deletable>();
  // Nothing may cover the page that opens.
  useNotificationClicks(() => {
    if (isMobile()) setSidebarOpen(false);
    setSearching(false);
    setDeleting(undefined);
    setAddingProject(false);
    setRemovingProject(undefined);
    setMovingDraft(undefined);
  });
  const handleDeleted = (id: string) => {
    draftStore.delete(id);
    addressStore.delete(id);
    if (id === chatId) navigate(newChatUrl, { replace: true });
  };
  const deleteForGood = async ({ kind, id }: Deletable) => {
    if (kind === "thread") {
      await threadsApi.remove(id);
      threadOutbox.clear(id);
      refreshThreads();
      return handleDeleted(id);
    }
    await api.deleteConversation(id);
    chatOutbox.clear(id);
    optimisticRemove(id);
    refresh();
    handleDeleted(id);
  };

  const handleDelete = (entry: SidebarEntry) => {
    if (entry.kind === "thread") setDeleting(entry);
    else void act(() => deleteForGood(entry));
  };

  // The invitation opens once, not again after a reload or on the way back.
  const startsWithInvite = location.state?.invite === true;
  useEffect(() => {
    if (startsWithInvite) navigate(location.pathname, { replace: true });
  }, [startsWithInvite, navigate, location.pathname]);

  // ── Mobile Swipe Gestures ──
  const touchStartX = useRef(0);
  const touchStartY = useRef(0);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
  }, []);

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      // What happens in a window above the page is not for the list.
      if (!isMobile() || (e.target as Element).closest("dialog")) return;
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

  // ── The open page ──
  const onMenuToggle = () => setSidebarOpen(true);

  /** The way to the other agents. */
  const headerButton = (conversationId: string) => {
    const summary = conversations.find(
      ({ id }) => id === conversationId,
    )?.summary;
    if (listed?.kind === "thread") {
      return (
        <button
          type="button"
          className="main-header-btn"
          onClick={() => navigate(urlOf(listed))}
        >
          Open thread
        </button>
      );
    }
    if (!hasOthers || !summary) return null;
    return (
      <ShareChatButton
        conversationId={conversationId}
        model={modelChoice.modelName}
        isRunning={summary.status === "CASCADE_RUN_STATUS_RUNNING"}
        onShared={(thread) => {
          refreshThreads();
          moveDraft(thread.id, draftText);
          navigate(threadUrl(thread), { state: { invite: true } });
        }}
      />
    );
  };

  const page = () => {
    if (isSettingsPage) {
      return (
        <>
          <PageHeader
            title="New Chat"
            project={projectSlug}
            onMenuToggle={onMenuToggle}
          />
          <SettingsPanel
            settings={settings}
            onUpdate={updateSettings}
            models={modelChoice.list}
            onBack={() => navigate(newChatUrl)}
            hasMachines={hasOthers || environments.length > 1}
          />
        </>
      );
    }
    if (threadId) {
      return (
        <ThreadView
          key={threadId}
          threadId={threadId}
          project={openProject}
          directory={directory}
          browserNotificationsEnabled={browserNotificationsEnabled}
          picker={picker}
          startsWithInvite={startsWithInvite}
          onMenuToggle={onMenuToggle}
          onChanged={refreshThreads}
          onDelete={(title) =>
            setDeleting({ kind: "thread", id: threadId, title })
          }
        />
      );
    }
    if (environmentId && adapterId && sessionId) {
      return (
        <SessionOpener
          session={{ environmentId, adapterId, nativeSessionId: sessionId }}
          directory={directory}
          onMenuToggle={onMenuToggle}
          onOpened={showThread}
        />
      );
    }
    const composer = {
      modelChoice,
      text: draftText,
      onTextChange: handleDraftChange,
      picker,
    };
    if (activeId) {
      return (
        <ConversationPage
          key={activeId}
          conversationId={activeId}
          summary={conversations.find(({ id }) => id === activeId)?.summary}
          project={openProject}
          isConnected={connected}
          unavailable={antigravityProblem}
          hasOthers={hasOthers}
          browserNotificationsEnabled={browserNotificationsEnabled}
          {...composer}
          onMenuToggle={onMenuToggle}
          onChanged={refresh}
        >
          {headerButton(activeId)}
        </ConversationPage>
      );
    }
    return (
      <NewChatPage
        key={newChatCount}
        choice={newChatChoice}
        onChoose={setNewChatChoice}
        isConnected={connected}
        problem={healthError ?? undefined}
        antigravityProblem={antigravityProblem}
        projectSlug={projectSlug}
        folderId={folderId}
        onProjectChange={(name, id) => navigate(newChatPath(name, id))}
        isFindingProject={isFindingProject}
        directory={directory}
        {...composer}
        onMenuToggle={onMenuToggle}
        onStarted={handleStarted}
      />
    );
  };

  return (
    <div
      className="app-layout"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <Sidebar
        entries={entries}
        projects={
          directory.projects && {
            folders: directory.projects,
            add: () => setAddingProject(true),
            open: openProjectFolder,
            remove: setRemovingProject,
          }
        }
        activeId={chatId ?? null}
        onOpen={openEntry}
        onNew={handleNew}
        onSearch={() => setSearching(true)}
        onDelete={handleDelete}
        onSettings={() => goTo(newChatPath(currentName, currentFolderId, true))}
        problem={problem}
        notes={[deleteProblem, directory.problem, ...directory.missing]}
        showsAgents={hasOthers}
        connected={connected}
        loading={loading}
        isOpen={sidebarOpen}
        onToggle={() => setSidebarOpen((v) => !v)}
      />
      {sidebarOpen && !mobile && <PanelDivider panel="sidebar" />}
      {/* Mobile backdrop: tap to close sidebar */}
      {sidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <main className="main-panel">{page()}</main>
      {addingProject && (
        <AddProjectDialog
          onClose={() => setAddingProject(false)}
          onAdded={(folder) => {
            setAddingProject(false);
            refreshThreads();
            openProjectFolder(folder);
          }}
        />
      )}
      {movingDraft && (
        <ConfirmDialog
          question="Move your new chat draft?"
          action="Move draft"
          onConfirm={async () => startIn(movingDraft)}
          onClose={() => setMovingDraft(undefined)}
        >
          Keep the text and attachments in {movingDraft.path}, and start with
          the default agent and permissions.
        </ConfirmDialog>
      )}
      {removingProject && (
        <ConfirmDialog
          question={`Remove “${removingProject.name}” from projects?`}
          action="Remove project"
          onConfirm={async () => {
            await projectsApi.remove(removingProject.id);
            refreshThreads();
          }}
          onClose={() => setRemovingProject(undefined)}
        >
          The folder {removingProject.path} and all chats stay where they are.
          Existing chats will still appear in the sidebar.
        </ConfirmDialog>
      )}
      {isSearching && (
        <SearchModal
          entries={entries}
          nameOf={nameOf}
          showsAgents={hasOthers}
          onOpen={openEntry}
          onClose={() => setSearching(false)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          question={`Delete “${deleting.title}”?`}
          action="Delete"
          onConfirm={() => deleteForGood(deleting)}
          onClose={() => setDeleting(undefined)}
        >
          The agents keep their own sessions.
        </ConfirmDialog>
      )}
    </div>
  );
}
