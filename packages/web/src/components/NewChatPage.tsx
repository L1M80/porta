import { useEffect, useState } from "react";
import { renumberMentions } from "../../../proxy/src/hub/addressing.js";
import {
  NEW_CHAT,
  newChatOutbox,
  type NewChatRequest,
  type StartedChat,
} from "../api/outboxes";
import type { AccessLevel, AgentInvite, AgentRef } from "../contract";
import { addressStore } from "../hooks/useAddress";
import type { AgentDirectory } from "../hooks/useAgentDirectory";
import { useDraft } from "../hooks/useDraft";
import type { ImagePicker } from "../hooks/useImagePicker";
import type { ModelChoice } from "../hooks/useModelChoice";
import { useNewAccess } from "../hooks/useNewAccess";
import { useOutbox } from "../hooks/useOutbox";
import { isMobile, useViewport } from "../hooks/useViewport";
import {
  folderOf,
  foldersInAntigravity,
  foldersOn,
  isSameFolder,
  projectAt,
} from "../transforms/projectFolders";
import {
  accessChoices,
  agentLabel,
  ANTIGRAVITY,
  findAgent,
  hasOtherAgents,
  isSameAgent,
  joinNames,
  LOCAL_ANTIGRAVITY,
  localFolderAgent,
  usualAgent,
  whyUnavailable,
} from "../utils/agents";
import { hideKeyboard } from "../utils/hideKeyboard";
import { lastPathSegment } from "../utils/workspaceNames";
import { AccessSelect } from "./AccessSelect";
import { AgentSelect } from "./AgentSelect";
import { Composer } from "./Composer";
import { FolderSelect } from "./FolderSelect";
import { IconFolder, IconNewChat, IconPlus, IconX } from "./Icons";
import { AgentModelSelect, ModelControls } from "./ModelSelect";
import { OutgoingMessages } from "./OutgoingMessages";
import { PageHeader } from "./PageHeader";
import { InviteDialog } from "./thread/InviteDialog";
import { AgentName } from "./ui/AgentName";
import { Typing } from "./ui/Busy";
import { IconButton } from "./ui/IconButton";
import { Problem } from "./ui/Problem";
import { Select } from "./ui/Select";
import {
  deliveryFor,
  groupModeOf,
  groupOptions,
  invitedAgents,
  type GroupDelivery,
} from "../transforms/recipients";

/** What the human has chosen for the next chat. Else it is what is usual. */
export interface NewChatChoice extends GroupDelivery {
  agent?: AgentRef;
  driverIndex?: number;
  /** Counts on one machine, and as long as its project is open. */
  folder?: { path: string; on: string; project?: string };
  access?: AccessLevel;
  model?: string;
  effort?: string;
  /** More agents that take part from the start. */
  others?: AgentInvite[];
}

interface Props {
  choice: NewChatChoice;
  onChoose: (choice: NewChatChoice) => void;
  /** Antigravity runs. */
  isConnected: boolean;
  /** Why nobody can be asked, or only Antigravity cannot. */
  problem?: string;
  antigravityProblem?: string;
  /** The project in the address of the page, or "unknown". */
  projectSlug?: string;
  /** The exact folder chosen from the sidebar, independent of the slug. */
  folderId?: string;
  onProjectChange: (project: string, folderId?: string) => void;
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
  choice,
  onChoose,
  isConnected,
  problem,
  antigravityProblem,
  projectSlug,
  folderId,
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
  const { environments, workspaces, projects } = directory;
  const saved = projects?.find((one) => one.id === folderId);
  const project =
    saved?.name ?? (projectSlug === "unknown" ? undefined : projectSlug);
  const {
    agent = folderId
      ? localFolderAgent(environments)
      : usualAgent(environments),
    others = [],
  } = choice;
  const { environmentId } = agent;
  const isAntigravity = isSameAgent(agent, LOCAL_ANTIGRAVITY);
  /** Somebody who has only Antigravity does not have to choose. */
  const hasChoice = !isAntigravity || hasOtherAgents(environments);
  /** Antigravity has a page of its own only for a chat without anybody else. */
  const isShared = !isAntigravity || others.length > 0;
  const sharedModel =
    choice.model ?? (isAntigravity ? modelChoice.modelName : undefined);
  const nameOf = (ref: AgentRef) =>
    isSameAgent(ref, LOCAL_ANTIGRAVITY)
      ? ANTIGRAVITY
      : agentLabel(environments, ref);
  const infoOf = (ref: AgentRef) => findAgent(environments, ref)?.agent;
  const group = [agent, ...others];
  const mentionable = invitedAgents(group.map(infoOf));
  const changeGroup = (next: NewChatChoice) => {
    // Removing or replacing an earlier session can change @codex-2 to @codex.
    const members = [next.agent ?? agent, ...(next.others ?? [])];
    const updated = invitedAgents(members.map(infoOf));
    const changes = new Map<string, string>();
    updated.forEach(({ handle }, i) => {
      const old = mentionable[group.indexOf(members[i])]?.handle;
      if (old && old !== handle) changes.set(old.toLowerCase(), handle);
    });
    if (changes.size) onTextChange(renumberMentions(text, changes));
    onChoose(next);
  };
  const info = infoOf(agent);
  const hasDraft = text.trim() !== "" || picker.images.length > 0;
  const access = useNewAccess(info, choice.access, hasDraft);
  const accessInHeader = useViewport(isMobile) && others.length === 0;
  const unavailable = isAntigravity
    ? antigravityProblem
    : whyUnavailable(environments, agent);

  /** Other machines have other folders. */
  const folders = isAntigravity
    ? foldersInAntigravity(workspaces, projects)
    : foldersOn(environmentId, directory);
  const known = (path = "") =>
    folders.find((folder) => isSameFolder(folder.path, path));
  const chosen = folderId
    ? environmentId === "local"
      ? saved?.path
      : undefined
    : choice.folder?.on === environmentId && choice.folder.project === project
      ? choice.folder.path
      : undefined;
  // No other folder will do: the agent would work in the wrong project.
  const usual =
    !folderId && project ? folderOf(project, folders)?.path : undefined;
  const path =
    known(chosen)?.path ?? (isAntigravity ? undefined : chosen) ?? usual ?? "";
  const folder =
    known(path) ?? (path.trim() ? { path: path.trim() } : undefined);
  const chooseFolder = (next: string) => {
    // One that Porta does not know stays with the project of the page.
    const selected =
      environmentId === "local" ? projectAt(projects, next) : undefined;
    const name =
      selected?.name ?? (known(next) ? lastPathSegment(next) : project);
    onChoose({
      ...choice,
      agent,
      folder: { path: next, on: environmentId, project: name },
    });
    if (name && (name !== project || selected?.id !== folderId))
      onProjectChange(name, selected?.id);
  };

  const draft = useDraft(text, onTextChange, picker);
  // Keep the default with the draft (including a picture without text)
  // across navigation. The draft store strips Auto on a full reload.
  useEffect(() => {
    if (hasDraft && access === "auto" && !choice.access)
      onChoose({ ...choice, agent, access });
  }, [access, agent, choice, hasDraft, onChoose]);

  const write = (next: string) => {
    if (folderId && !environments.length) return onTextChange(next);
    // The text is for what the human sees. What is usual can change meanwhile:
    // the agent, or the last used one of several copies of a project.
    const folder =
      path &&
      (chosen === undefined || (folderId && choice.folder?.path !== path))
        ? { path, on: environmentId, project }
        : choice.folder;
    if (!choice.agent || folder !== choice.folder)
      onChoose({ ...choice, agent, folder });
    onTextChange(next);
  };
  /** What was sent from here, as long as it stands on the page. */
  const [sent, setSent] = useState<NewChatRequest>();
  const allFailed = useOutbox(newChatOutbox, NEW_CHAT).filter(
    ({ problem }) => problem,
  );
  const isStarting =
    !!sent && !allFailed.some(({ request }) => request === sent);
  // Each project has a page of its own.
  const failed = allFailed.filter(({ request }) => request.project === project);
  const hasBegun = isStarting || failed.some(({ request }) => request === sent);
  /** What was not sent can be for others than those on the page. */
  const receiverOf = ({ agent, others = [], folder }: NewChatRequest) => {
    const { path: used = "" } = folder ?? {};
    return [
      hasChoice && joinNames([agent, ...others].map(nameOf)),
      path !== "" && !isSameFolder(used, path) && used,
    ]
      .filter(Boolean)
      .join(", ");
  };

  const start = async (request: NewChatRequest, isForNext = false) => {
    setSent(request);
    // A second page can be opened even before the server replies. The
    // confirmed permission belongs only to this request (including retries).
    if (
      !isForNext &&
      (choice.access === "full" || others.some((one) => one.access === "full"))
    )
      onChoose({});
    const chat = await newChatOutbox.send(NEW_CHAT, request);
    if (!chat) return;
    if (chat.group && !Object.keys(addressStore.get(chat.id)).length)
      addressStore.set(chat.id, {
        everyone: chat.group,
        ...deliveryFor(groupModeOf(request)),
      });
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
          ...(others.length ? deliveryFor(groupModeOf(choice)) : {}),
          ...(others.length && choice.driverIndex !== undefined
            ? { driverIndex: choice.driverIndex }
            : {}),
          others,
          project,
          model: isShared ? sharedModel : modelChoice.model,
          ...(isShared && choice.effort ? { effort: choice.effort } : {}),
          plannerType: modelChoice.mode,
        }),
      { asPixels: isShared },
    );
  // In outboxes from before multi-agent starts the model field always
  // belonged to Antigravity, even on a message for another agent.
  const forRetry = (request: NewChatRequest) =>
    !request.others && !isSameAgent(request.agent, LOCAL_ANTIGRAVITY)
      ? { ...request, model: undefined }
      : request;
  const edit = (request: NewChatRequest) => {
    const { agent, access, model, effort, others } = forRetry(request);
    const { path = "" } = request.folder ?? {};
    const folder = { path, on: agent.environmentId, project };
    onChoose({
      agent,
      folder,
      access,
      model,
      effort,
      others,
      driverIndex: request.driverIndex,
      ...deliveryFor(groupModeOf(request)),
    });
    draft.putBack(request);
  };

  // Antigravity can do without a folder. But the agent would work in another
  // project than the one that the page names.
  const mustChoose =
    !folder &&
    (!!folderId ||
      isShared ||
      (!!project && folders.length > 0 && !isFindingProject));
  const lacksFolder =
    mustChoose ||
    (!folder && isFindingProject) ||
    (!!folderId && !environments.length);
  const canChooseFolder =
    !isAntigravity ||
    (folders.length > 0 && (isShared || mustChoose || !!folder));
  const accessControl = !isAntigravity && (
    <AccessSelect
      agent={info}
      value={access}
      onChange={(access) => onChoose({ ...choice, agent, access })}
    />
  );
  const controls = isShared ? (
    <>
      <AgentModelSelect
        agent={agent}
        value={sharedModel}
        onChange={(model) => onChoose({ ...choice, model, effort: undefined })}
        effort={choice.effort}
        onEffortChange={(effort) => onChoose({ ...choice, effort })}
      />
      {!accessInHeader && accessControl}
    </>
  ) : (
    <ModelControls choice={modelChoice} />
  );
  /** What the human chose for an agent when they invited it. */
  const settingsOf = ({ access, cwd, ...ref }: AgentInvite) =>
    [
      cwd && lastPathSegment(cwd),
      accessChoices(infoOf(ref)).find(({ level }) => level === access)?.name,
    ]
      .filter(Boolean)
      .join(" · ");

  const updateGuest = (index: number, change: Partial<AgentInvite>) =>
    onChoose({
      ...choice,
      others: others.map((entry, i) =>
        i === index ? { ...entry, ...change } : entry,
      ),
    });

  const [inviting, setInviting] = useState(false);
  const missing = folderId && projects && !saved && !directory.refreshing;
  const warning =
    problem ??
    (missing
      ? "This project was removed. Choose a folder to continue."
      : unavailable);
  return (
    <>
      <PageHeader
        title="New Chat"
        agents={
          hasChoice && isStarting
            ? [sent.agent, ...(sent.others ?? [])].map((ref, index) => ({
                id: String(index),
                name: nameOf(ref),
                adapterId: ref.adapterId,
                state: "Starting…",
              }))
            : undefined
        }
        project={saved?.name ?? projectSlug}
        onMenuToggle={onMenuToggle}
      >
        {hasChoice && (
          <button
            type="button"
            className="main-header-btn"
            onClick={() => setInviting(true)}
          >
            <IconPlus size={12} /> Invite
          </button>
        )}
        {accessInHeader && accessControl}
      </PageHeader>
      <div className="chat-area" onTouchMove={hideKeyboard}>
        <div className="chat-area-inner">
          <OutgoingMessages
            messages={isStarting ? [...failed, { request: sent }] : failed}
            // What the human has written by then is for another chat.
            onSendAgain={(request) => void start(forRetry(request), hasDraft)}
            onEdit={picker.isPreparing ? undefined : edit}
            onDiscard={({ clientMessageId }) => {
              newChatOutbox.discard(NEW_CHAT, clientMessageId);
              setSent(undefined);
            }}
            receiverOf={receiverOf}
          />
          {isStarting && <Typing className="chat-block" />}
        </div>
        {!hasBegun && (
          <div className="chat-empty">
            <div className="chat-empty-icon">
              <IconNewChat size={48} />
            </div>
            <div className="chat-empty-text">Start a conversation</div>
            <div className="new-chat-choices">
              {hasChoice && (
                <AgentSelect
                  environments={environments}
                  value={agent}
                  onChange={(next) =>
                    changeGroup(
                      isSameAgent(agent, next)
                        ? { ...choice, agent: next }
                        : { agent: next, folder: choice.folder, others },
                    )
                  }
                />
              )}
              {canChooseFolder ? (
                <FolderSelect
                  key={environmentId}
                  folders={folders}
                  value={path}
                  onChange={chooseFolder}
                  placeholder={projectSlug}
                  allowsOther={!isAntigravity}
                />
              ) : (
                <div className="chat-empty-project">
                  <IconFolder size={13} /> {projectSlug ?? "Others"}
                </div>
              )}
              {others.length > 0 && controls}
              {others.length > 0 && (
                <Select
                  label="Reply order"
                  options={groupOptions}
                  value={groupModeOf(choice)}
                  onChange={(order) =>
                    onChoose({ ...choice, ...deliveryFor(order) })
                  }
                />
              )}
              {others.length > 0 && (
                <Select
                  label="Driver"
                  options={[
                    {
                      value: "",
                      label: "No Driver",
                      note: "Independent agents",
                    },
                    ...[agent, ...others].map((ref, index) => ({
                      value: String(index),
                      label: `Driver: ${nameOf(ref)}`,
                      note:
                        (index === 0 ? folder?.path : others[index - 1].cwd) ||
                        `Agent ${index + 1}`,
                    })),
                  ]}
                  value={String(choice.driverIndex ?? "")}
                  onChange={(index) =>
                    onChoose({
                      ...choice,
                      driverIndex: index === "" ? undefined : Number(index),
                    })
                  }
                />
              )}
            </div>
            {others.map((other, index) => (
              <div key={index} className="new-chat-agent">
                <AgentName name={nameOf(other)} adapterId={other.adapterId} />
                <span className="hint one-line">{settingsOf(other)}</span>
                <AgentModelSelect
                  agent={other}
                  value={other.model}
                  effort={other.effort}
                  onChange={(model) =>
                    updateGuest(index, { model, effort: undefined })
                  }
                  onEffortChange={(effort) => updateGuest(index, { effort })}
                  isGoingOn={!!other.nativeSessionId}
                />
                <IconButton
                  icon={<IconX size={12} />}
                  label={`Remove ${nameOf(other)}`}
                  onClick={() =>
                    changeGroup({
                      ...choice,
                      driverIndex:
                        others.length === 1 || choice.driverIndex === index + 1
                          ? undefined
                          : choice.driverIndex && choice.driverIndex > index + 1
                            ? choice.driverIndex - 1
                            : choice.driverIndex,
                      others: others.filter((one) => one !== other),
                    })
                  }
                />
              </div>
            ))}
          </div>
        )}
      </div>
      <Composer
        draft={{ ...draft, setText: write }}
        mentionable={isShared ? mentionable : undefined}
        onSend={send}
        disabled={isAntigravity ? !isConnected : !!unavailable}
        isWaiting={lacksFolder || isStarting}
        placeholder={mustChoose ? "Select a project first" : undefined}
        above={warning && <Problem>{warning}</Problem>}
      >
        {others.length === 0 && controls}
      </Composer>
      {inviting && (
        <InviteDialog
          directory={directory}
          project={project}
          others={[{ ...agent, cwd: folder?.path }, ...others]}
          onInvite={async (invite) =>
            onChoose({ ...choice, others: [...others, invite] })
          }
          onClose={() => setInviting(false)}
        />
      )}
    </>
  );
}
