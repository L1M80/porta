import { useMemo, useState, type FormEvent } from "react";
import { threadsApi } from "../../api/threads";
import type {
  AccessLevel,
  AgentRef,
  NativeSession,
  Participant,
  ShareSelection,
} from "../../contract";
import { useAction } from "../../hooks/useAction";
import type { AgentDirectory } from "../../hooks/useAgentDirectory";
import { useIsMounted } from "../../hooks/useIsMounted";
import { foldersOn } from "../../transforms/projectFolders";
import type { ThreadState } from "../../transforms/threadState";
import { findAgent, isSameAgent, sessionKey } from "../../utils/agents";
import { AccessSelect } from "../AccessSelect";
import { AgentSelect } from "../AgentSelect";
import { Dialog } from "../Dialog";
import { FolderSelect } from "../FolderSelect";
import { MoreAgentsHint } from "../MoreAgentsHint";
import { ShareChoice } from "./ShareChoice";

interface Props {
  state: ThreadState;
  directory: AgentDirectory;
  onLoadOlder: () => void;
  onInvited: (participant: Participant) => void;
  onClose: () => void;
}

/** Adds an agent to the thread, and decides what it gets to read. */
export function InviteDialog({
  state,
  directory,
  onLoadOlder,
  onInvited,
  onClose,
}: Props) {
  const { id: threadId, participants, project } = state.thread;
  const { environments, sessions } = directory;
  const [agent, setAgent] = useState<AgentRef>();
  const [session, setSession] = useState<NativeSession>();
  const [folder, setFolder] = useState("");
  const [access, setAccess] = useState<AccessLevel>("ask");
  const [model, setModel] = useState("");
  const [share, setShare] = useState<ShareSelection>({ mode: "none" });
  const { problem, busy, run } = useAction();
  const isMounted = useIsMounted();

  const folders = useMemo(
    () => (agent ? foldersOn(agent.environmentId, directory) : []),
    [agent, directory],
  );
  // One session belongs to one thread at most.
  const free = sessions.filter(
    (one) => agent && isSameAgent(one, agent) && !one.threadId,
  );
  // The list is read again and again, and an agent can miss in it for a while.
  // What the human has chosen stays, and Porta says if it cannot be used.
  const isListed = (chosen: NativeSession) =>
    free.some((one) => sessionKey(one) === sessionKey(chosen));
  if (session && !isListed(session)) free.unshift(session);
  const inProject = free.filter((one) => one.project?.name === project?.name);
  const elsewhere = free.filter((one) => !inProject.includes(one));

  const choose = (next: AgentRef) => {
    setAgent(next);
    setSession(undefined);
    // An agent works where the others on its machine already do.
    const neighbor = participants.find(
      ({ agent: other }) =>
        other?.environmentId === next.environmentId && other.cwd,
    );
    const known = foldersOn(next.environmentId, directory);
    setFolder(
      neighbor?.agent?.cwd ??
        known.find(({ name }) => name === project?.name)?.path ??
        "",
    );
  };

  const invite = (event: FormEvent) => {
    event.preventDefault();
    if (!agent) return;
    void run(async () => {
      const { participant } = await threadsApi.invite(threadId, {
        ...agent,
        ...(session
          ? { nativeSessionId: session.nativeSessionId }
          : { cwd: folder }),
        ...(model.trim() ? { model: model.trim() } : {}),
        access,
        share,
      });
      if (isMounted()) onInvited(participant);
    });
  };

  const sessionOptions = (label: string, options: typeof sessions) =>
    options.length > 0 && (
      <optgroup label={label}>
        {options.map(({ nativeSessionId, title }) => (
          <option key={nativeSessionId} value={nativeSessionId}>
            {title}
          </option>
        ))}
      </optgroup>
    );

  return (
    <Dialog title="Invite an agent" onClose={onClose}>
      <form className="dialog-form" onSubmit={invite}>
        <div className="field">
          <span>Agent</span>
          <AgentSelect
            environments={environments}
            value={agent}
            onChange={choose}
          />
          <MoreAgentsHint environments={environments} />
        </div>
        {agent && (
          <>
            {state.messages.length > 0 && (
              <ShareChoice
                value={share}
                onChange={setShare}
                messages={state.messages}
                participants={participants}
                hasMore={state.hasMoreMessages}
                onLoadOlder={onLoadOlder}
              />
            )}
            <div className="field">
              <span>Session</span>
              <select
                className="settings-select"
                aria-label="Session"
                value={session?.nativeSessionId ?? ""}
                onChange={({ target }) =>
                  setSession(
                    free.find((one) => one.nativeSessionId === target.value),
                  )
                }
              >
                <option value="">New session</option>
                {sessionOptions(
                  `In ${project?.name ?? "no project"}`,
                  inProject,
                )}
                {sessionOptions("Other projects", elsewhere)}
              </select>
              {session && (
                <p className="thread-hint">
                  The agent goes on from this session. What the session already
                  contains does not appear in the thread.
                </p>
              )}
            </div>
            {!session && (
              <div className="field">
                <span>Folder</span>
                <FolderSelect
                  key={agent.environmentId}
                  folders={folders}
                  value={folder}
                  onChange={setFolder}
                />
              </div>
            )}
            <div className="field">
              <span>Access</span>
              <AccessSelect
                agent={findAgent(environments, agent)?.agent}
                value={access}
                onChange={setAccess}
              />
            </div>
            <label className="field">
              Model
              <input
                type="text"
                className="text-field"
                placeholder="The agent's default"
                spellCheck={false}
                autoCapitalize="off"
                value={model}
                onChange={({ target }) => setModel(target.value)}
              />
            </label>
          </>
        )}
        {problem && <div role="alert">{problem}</div>}
        <div className="dialog-actions">
          <button type="button" className="thread-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="thread-btn primary"
            disabled={!agent || busy || (!session && !folder.trim())}
          >
            {busy ? "Inviting…" : "Invite"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
