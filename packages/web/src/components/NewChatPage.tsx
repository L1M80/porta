import { useState } from "react";
import {
  NEW_CHAT,
  newChatOutbox,
  type NewChatRequest,
  type StartedChat,
} from "../api/outboxes";
import type { AccessLevel, AgentRef } from "../contract";
import type { AgentDirectory } from "../hooks/useAgentDirectory";
import { useDraft } from "../hooks/useDraft";
import type { ImagePicker } from "../hooks/useImagePicker";
import type { ModelChoice } from "../hooks/useModelChoice";
import { useOutbox } from "../hooks/useOutbox";
import {
  folderOf,
  foldersInAntigravity,
  foldersOn,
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
   * `text` is what the human has written since. Without it, they have gone to
   * another page.
   */
  onStarted: (chat: StartedChat, text?: string) => void;
}

/** Begins a chat: with whom, in which folder, and how freely it may act. */
export function NewChatPage({
  agent,
  onAgentChange,
  unavailable,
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
  const [chosen, setChosen] = useState<{ path: string; on: string }>();
  const folders = isAntigravity
    ? foldersInAntigravity(workspaces)
    : foldersOn(environmentId, directory);
  const known = (path = "") => folders.find((folder) => folder.path === path);
  const isChosen =
    chosen?.on === environmentId && (!isAntigravity || known(chosen.path));
  // No other folder will do: the agent would work in the wrong project.
  const usual = project ? folderOf(project, folders) : undefined;
  const path = (isChosen ? chosen.path : usual?.path) ?? "";
  const folder =
    known(path.trim()) ?? (path.trim() ? { path: path.trim() } : undefined);
  const chooseFolder = (next: string) => {
    setChosen({ path: next, on: environmentId });
    if (known(next)) onProjectChange(lastPathSegment(next));
  };

  const draft = useDraft(text, onTextChange, picker);
  const outgoing = useOutbox(newChatOutbox, NEW_CHAT);
  /** The message that this page waits for. */
  const [sent, setSent] = useState<NewChatRequest>();
  const failed = outgoing.filter(({ problem }) => problem);
  const isStarting = !!sent && !failed.some(({ request }) => request === sent);

  const start = async (request: NewChatRequest) => {
    setSent(request);
    const chat = await newChatOutbox.send(NEW_CHAT, request);
    if (!chat) return setSent(undefined);
    onStarted(chat, draft.input.current?.value);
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
          project: project ?? "unknown",
          model: modelChoice.model,
          plannerType: modelChoice.mode,
        }),
      { asPixels: !isAntigravity },
    );
  const edit = (request: NewChatRequest) => {
    onAgentChange(request.agent);
    setChosen({
      path: request.folder?.path ?? "",
      on: request.agent.environmentId,
    });
    setAccess(request.access);
    draft.putBack(request);
  };

  // Antigravity can do without a folder, but not before Porta has looked.
  const lacksFolder = !folder && (!isAntigravity || isFindingProject);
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
            onSendAgain={(request) => void start(request)}
            onEdit={picker.isPreparing ? undefined : edit}
            onDiscard={({ clientMessageId }) =>
              newChatOutbox.discard(NEW_CHAT, clientMessageId)
            }
            nameOf={hasChoice ? ({ agent: to }) => nameOf(to) : undefined}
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
            <p>Start a conversation</p>
            {hasChoice && (
              <AgentSelect
                environments={environments}
                value={agent}
                onChange={onAgentChange}
              />
            )}
            <FolderSelect
              key={environmentId}
              folders={folders}
              value={path}
              onChange={chooseFolder}
              allowsOther={!isAntigravity}
              placeholder={isAntigravity ? "No folder" : undefined}
            />
            {hasChoice && (
              <AccessSelect
                agent={findAgent(environments, agent)?.agent}
                value={access}
                onChange={setAccess}
              />
            )}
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
        draft={draft}
        onSend={send}
        disabled={!!unavailable}
        isWaiting={lacksFolder || isStarting}
        placeholder={
          lacksFolder && !isAntigravity
            ? "Choose a folder first"
            : `Ask ${nameOf(agent)}`
        }
      >
        {isAntigravity && <ModelControls choice={modelChoice} />}
      </Composer>
    </>
  );
}
