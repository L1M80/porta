import { useEffect, useState } from "react";
import {
  NEW_CHAT,
  newChatOutbox,
  type NewChatRequest,
  type StartedChat,
} from "../api/outboxes";
import type { AccessLevel, AgentRef } from "../contract";
import type { AgentDirectory } from "../hooks/useAgentDirectory";
import { useDraft } from "../hooks/useDraft";
import { placeStore, type NewChatPlace } from "../hooks/useDraftText";
import type { ImagePicker } from "../hooks/useImagePicker";
import type { ModelChoice } from "../hooks/useModelChoice";
import { useOutbox } from "../hooks/useOutbox";
import {
  folderOf,
  foldersInAntigravity,
  foldersOn,
  isSameFolder,
} from "../transforms/projectFolders";
import {
  agentLabel,
  ANTIGRAVITY,
  findAgent,
  hasOtherAgents,
  isSameAgent,
  LOCAL_ANTIGRAVITY,
} from "../utils/agents";
import { hideKeyboard } from "../utils/hideKeyboard";
import { lastPathSegment } from "../utils/workspaceNames";
import { AccessSelect } from "./AccessSelect";
import { AgentSelect } from "./AgentSelect";
import { AtWork } from "./AtWork";
import { Composer } from "./Composer";
import { FolderSelect } from "./FolderSelect";
import { IconNewChat } from "./Icons";
import { ModelControls } from "./ModelSelect";
import { MoreAgentsHint } from "./MoreAgentsHint";
import { OutgoingMessages } from "./OutgoingMessages";
import { PageHeader } from "./PageHeader";
import { Problem } from "./ui/Problem";

interface Props {
  agent: AgentRef;
  onAgentChange: (agent: AgentRef) => void;
  /** Why the agent cannot be asked. */
  unavailable?: string;
  /** Why the page may have nothing to choose from. */
  problem?: string;
  /** The project in the address of the page. */
  project?: string;
  onProjectChange: (project: string) => void;
  /** Porta still looks for the project, or for its folder. */
  isFindingProject: boolean;
  directory: AgentDirectory;
  modelChoice: ModelChoice;
  text: string;
  onTextChange: (text: string) => void;
  picker: ImagePicker;
  onMenuToggle: () => void;
  /**
   * @param text What the human has written since. Without it, they have gone to
   *   another page.
   * @param isForNext Whether that is for the next chat. Else it goes along.
   */
  onStarted: (chat: StartedChat, text?: string, isForNext?: boolean) => void;
}

/** Begins a chat: with whom, in which folder, and how freely it may act. */
export function NewChatPage({
  agent,
  onAgentChange,
  unavailable,
  problem,
  project,
  onProjectChange,
  isFindingProject,
  directory,
  modelChoice,
  text,
  onTextChange,
  picker,
  onMenuToggle,
  onStarted,
}: Props) {
  const { environments, workspaces } = directory;
  const { environmentId } = agent;
  const isAntigravity = isSameAgent(agent, LOCAL_ANTIGRAVITY);
  /** Somebody who has only Antigravity does not have to choose. */
  const hasChoice = !isAntigravity || hasOtherAgents(environments);
  const nameOf = (ref: AgentRef) =>
    isSameAgent(ref, LOCAL_ANTIGRAVITY)
      ? ANTIGRAVITY
      : agentLabel(environments, ref);

  const [access, setAccess] = useState<AccessLevel>("ask");
  /** Other machines have other folders. */
  const [chosen, setChosen] = useState(() => placeStore.get()?.folder);
  const folders = isAntigravity
    ? foldersInAntigravity(workspaces)
    : foldersOn(environmentId, directory);
  const known = (path = "") =>
    folders.find((folder) => isSameFolder(folder.path, path));
  const isChosen =
    chosen?.on === environmentId && (!isAntigravity || known(chosen.path));
  // No other folder will do: the agent would work in the wrong project.
  const usual = project ? folderOf(project, folders) : undefined;
  const path = isChosen
    ? (known(chosen.path)?.path ?? chosen.path)
    : (usual?.path ?? "");
  const folder =
    known(path.trim()) ?? (path.trim() ? { path: path.trim() } : undefined);

  /** The text is still there later, and it has to go to the same place. */
  const putPlace = (changes: Partial<NewChatPlace> = {}) =>
    placeStore.set({
      project,
      // Before the list of agents is there, this one is only a guess.
      agent: environments.length > 0 ? agent : placeStore.get()?.agent,
      folder: chosen,
      ...changes,
    });
  /**
   * The text goes where the page says now. The lists go on changing, and a copy
   * of the project has the same name.
   */
  const keepPlace = () => {
    const place =
      path && chosen?.on !== environmentId
        ? { path, on: environmentId }
        : chosen;
    setChosen(place);
    putPlace({ folder: place });
  };
  const write = (next: string) => {
    keepPlace();
    onTextChange(next);
  };
  const chooseAgent = (next: AgentRef) => {
    putPlace({ agent: next });
    onAgentChange(next);
  };
  const chooseFolder = (next: string) => {
    const place = { path: next, on: environmentId };
    setChosen(place);
    if (!known(next)) return putPlace({ folder: place });
    putPlace({ folder: place, project: lastPathSegment(next) });
    onProjectChange(lastPathSegment(next));
  };

  // The page of another project can open meanwhile, for example on the way back.
  // It must not take the text over.
  useEffect(() => {
    const place = placeStore.get();
    if (!place || place.project === project) return;
    if (place.project) onProjectChange(place.project);
    // Porta did not know a project when the text was written.
    else keepPlace();
    // Only another page or another text matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, project]);

  const draft = useDraft(text, onTextChange, picker);
  const outgoing = useOutbox(newChatOutbox, NEW_CHAT);
  /** The message that this page waits for. */
  const [sent, setSent] = useState<NewChatRequest>();
  const hasDraft = text.trim() !== "" || picker.images.length > 0;
  const failed = outgoing.filter(({ problem }) => problem);
  const isStarting = !!sent && !failed.some(({ request }) => request === sent);
  /** What was not sent can be for another folder than the one on the page. */
  const receiverOf = (request: NewChatRequest) => {
    const { path: used = "" } = request.folder ?? {};
    const isElsewhere =
      request.project !== project || (path !== "" && !isSameFolder(used, path));
    return [hasChoice && nameOf(request.agent), isElsewhere && used]
      .filter(Boolean)
      .join(", ");
  };

  const start = async (request: NewChatRequest, isForNext = false) => {
    setSent(request);
    const chat = await newChatOutbox.send(NEW_CHAT, request);
    if (!chat) return setSent(undefined);
    onStarted(chat, draft.input.current?.value, isForNext);
    newChatOutbox.discard(NEW_CHAT, request.clientMessageId);
  };
  const send = () =>
    draft.send(
      (message) =>
        void start({
          ...message,
          agent,
          folder,
          access,
          project,
          model: modelChoice.model,
          plannerType: modelChoice.mode,
        }),
      { asPixels: !isAntigravity },
    );
  const edit = (request: NewChatRequest) => {
    const { agent: to, project: earlier, folder: used } = request;
    const place = { path: used?.path ?? "", on: to.environmentId };
    onAgentChange(to);
    setChosen(place);
    setAccess(request.access);
    placeStore.set({ project: earlier, agent: to, folder: place });
    draft.putBack(request);
  };

  // Antigravity can do without a folder, but if it knows any, it can take one of
  // them by itself.
  const mustChoose =
    !folder && (!isAntigravity || (folders.length > 0 && !isFindingProject));
  const lacksFolder = mustChoose || (!folder && isFindingProject);
  return (
    <>
      <PageHeader
        title="New Chat"
        project={project}
        onMenuToggle={onMenuToggle}
      />
      <div className="chat-area" onTouchMove={hideKeyboard}>
        <div className="chat-area-inner">
          <OutgoingMessages
            messages={isStarting ? [...failed, { request: sent }] : failed}
            // What the human has written by then is for another chat.
            onSendAgain={(request) => void start(request, hasDraft)}
            onEdit={picker.isPreparing ? undefined : edit}
            onDiscard={({ clientMessageId }) =>
              newChatOutbox.discard(NEW_CHAT, clientMessageId)
            }
            receiverOf={receiverOf}
          />
          {isStarting && (
            <AtWork
              name={nameOf(sent.agent)}
              adapterId={sent.agent.adapterId}
              state="Starting…"
            />
          )}
        </div>
        {!isStarting && (
          <div className="new-chat">
            <IconNewChat size={48} />
            <p className="new-chat-text">Start a conversation</p>
            <div className="new-chat-choices">
              {hasChoice && (
                <AgentSelect
                  environments={environments}
                  value={agent}
                  onChange={chooseAgent}
                />
              )}
              <FolderSelect
                key={environmentId}
                folders={folders}
                value={path}
                onChange={chooseFolder}
                allowsOther={!isAntigravity}
                placeholder={mustChoose ? undefined : "No folder"}
              />
            </div>
            {problem && <Problem>{problem}</Problem>}
            {unavailable && (
              <>
                <Problem>{unavailable}</Problem>
                <MoreAgentsHint environments={environments} />
              </>
            )}
          </div>
        )}
      </div>
      <Composer
        draft={{ ...draft, setText: write }}
        onSend={send}
        disabled={!!unavailable}
        isWaiting={lacksFolder || isStarting}
        placeholder={
          mustChoose ? "Choose a folder first" : `Ask ${nameOf(agent)}`
        }
      >
        {isAntigravity ? (
          <ModelControls choice={modelChoice} />
        ) : (
          <AccessSelect
            agent={findAgent(environments, agent)?.agent}
            value={access}
            onChange={setAccess}
          />
        )}
      </Composer>
    </>
  );
}
