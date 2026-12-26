import { useState } from "react";
import { threadsApi } from "../api/threads";
import type { AccessLevel, AgentRef, ThreadSummary } from "../contract";
import { useAction } from "../hooks/useAction";
import type { AgentDirectory } from "../hooks/useAgentDirectory";
import type { ImagePicker } from "../hooks/useImagePicker";
import { useIsMounted } from "../hooks/useIsMounted";
import { foldersOn } from "../transforms/projectFolders";
import { agentLabel, findAgent, whyUnavailable } from "../utils/agents";
import { newId } from "../utils/newId";
import { AccessSelect } from "./AccessSelect";
import { AgentSelect } from "./AgentSelect";
import { FolderSelect } from "./FolderSelect";
import { IconMessageCircle } from "./Icons";
import { ThreadComposer } from "./thread/ThreadComposer";

interface Props {
  agent: AgentRef;
  onAgentChange: (agent: AgentRef) => void;
  projectName?: string;
  directory: AgentDirectory;
  draft: string;
  onDraftChange: (text: string) => void;
  picker: ImagePicker;
  onCreated: (thread: ThreadSummary) => void;
}

/**
 * The last message without an answer from Porta. Sent once more in the same
 * way, it keeps its ID, so a retry adds no thread. The draft outlives the form
 * below, and so does this.
 */
let attempt: { content: string; clientMessageId: string } | undefined;

/** Starts a thread with an agent that works through Porta's shared threads. */
export function NewThread({
  agent,
  onAgentChange,
  projectName,
  directory,
  draft,
  onDraftChange,
  picker,
  onCreated,
}: Props) {
  const folders = foldersOn(agent.environmentId, directory);
  const [chosenFolder, setChosenFolder] = useState<string>();
  const [access, setAccess] = useState<AccessLevel>("ask");
  const { problem, busy, run } = useAction();
  const isMounted = useIsMounted();

  // No other folder will do: the agent would work in the wrong project.
  const inProject = folders.find(({ name }) => name === projectName);
  const folder = chosenFolder ?? inProject?.path ?? "";
  const name = agentLabel(directory.environments, agent);
  const unavailable = whyUnavailable(directory.environments, agent);

  const start = () =>
    void run(async () => {
      const picked = picker.images;
      const images =
        picked.length > 0 ? await picker.prepare({ asPixels: true }) : [];
      if (!images) return;
      const cwd = folder.trim();
      const known = folders.find(({ path }) => path === cwd);
      const agents = [{ ...agent, access, ...(cwd ? { cwd } : {}) }];
      const content = JSON.stringify([agents, draft, images]);
      if (attempt?.content !== content) {
        attempt = { content, clientMessageId: newId() };
      }
      const { clientMessageId } = attempt;
      const { thread } = await threadsApi.create({
        ...(known ? { project: known } : {}),
        agents,
        message: {
          text: draft,
          ...(images.length > 0 ? { images } : {}),
          clientMessageId,
        },
      });
      attempt = undefined;
      onDraftChange("");
      picker.remove(picked);
      // The human may be reading something else by now.
      if (isMounted()) onCreated(thread);
    });

  return (
    <>
      <div className="chat-area">
        <div className="chat-empty">
          <div className="chat-empty-icon">
            <IconMessageCircle size={48} />
          </div>
          <div className="chat-empty-text">Start a conversation</div>
          <div className="new-chat-choices">
            <AgentSelect
              environments={directory.environments}
              value={agent}
              onChange={(next) => {
                if (next.environmentId !== agent.environmentId) {
                  setChosenFolder(undefined);
                }
                onAgentChange(next);
              }}
            />
            <FolderSelect
              key={agent.environmentId}
              folders={folders}
              value={folder}
              onChange={setChosenFolder}
            />
            <AccessSelect
              agent={findAgent(directory.environments, agent)?.agent}
              value={access}
              onChange={setAccess}
            />
          </div>
          {unavailable && (
            <div className="chat-problem-text">{unavailable}</div>
          )}
        </div>
      </div>
      {problem && (
        <div className="thread-notice" role="alert">
          {problem}
        </div>
      )}
      <ThreadComposer
        text={draft}
        onTextChange={onDraftChange}
        picker={picker}
        onSend={start}
        disabled={busy || !!unavailable || !folder.trim()}
        placeholder={folder.trim() ? `Ask ${name}` : "Choose a folder first"}
      />
    </>
  );
}
