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
import { NO_PROJECT } from "../../transforms/sidebarEntries";
import type { ThreadState } from "../../transforms/threadState";
import { findAgent, isSameAgent, sessionKey } from "../../utils/agents";
import { AccessSelect } from "../AccessSelect";
import { AgentSelect } from "../AgentSelect";
import { FolderSelect } from "../FolderSelect";
import { MoreAgentsHint } from "../MoreAgentsHint";
import { Dialog } from "../ui/Dialog";
import { Field, TextField } from "../ui/Field";
import { Problem } from "../ui/Problem";
import { Select } from "../ui/Select";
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
  /** With one of these, an agent that has left is back under its old name. */
  const fromHere = free.filter((one) =>
    participants.some(
      ({ agent: other }) =>
        other &&
        isSameAgent(other, one) &&
        other.nativeSessionId === one.nativeSessionId,
    ),
  );
  const others = free.filter((one) => !fromHere.includes(one));
  const inProject = others.filter((one) => one.project?.name === project?.name);
  const elsewhere = others.filter((one) => !inProject.includes(one));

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

  const optionsOf = (some: NativeSession[], group: string) =>
    some.map(({ nativeSessionId, title }) => ({
      value: nativeSessionId,
      label: title,
      group,
    }));

  return (
    <Dialog title="Invite an agent" onClose={onClose}>
      <form className="dialog-form invite-form" onSubmit={invite}>
        <Field label="Agent">
          <AgentSelect
            environments={environments}
            value={agent}
            onChange={choose}
          />
          <MoreAgentsHint environments={environments} />
        </Field>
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
            <Field label="Session">
              <Select
                label="Session"
                options={[
                  { value: "", label: "New session" },
                  ...optionsOf(fromHere, "From this thread"),
                  ...optionsOf(inProject, project ? `In ${project.name}` : NO_PROJECT),
                  ...optionsOf(elsewhere, "Other projects"),
                ]}
                value={session?.nativeSessionId ?? ""}
                onChange={(id) =>
                  setSession(free.find((one) => one.nativeSessionId === id))
                }
              />
              {session && (
                <p className="hint">
                  The agent goes on from this session. What the session already
                  contains is not added to the thread.
                </p>
              )}
            </Field>
            {!session && (
              <Field label="Folder">
                <FolderSelect
                  key={agent.environmentId}
                  folders={folders}
                  value={folder}
                  onChange={setFolder}
                />
              </Field>
            )}
            <Field label="Access">
              <AccessSelect
                agent={findAgent(environments, agent)?.agent}
                value={access}
                onChange={setAccess}
              />
            </Field>
            <Field label="Model">
              <TextField
                label="Model"
                placeholder="The agent's default"
                spellCheck={false}
                autoCapitalize="off"
                value={model}
                onChange={({ target }) => setModel(target.value)}
              />
            </Field>
          </>
        )}
        {problem && <Problem>{problem}</Problem>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={!agent || busy || (!session && !folder.trim())}
          >
            {busy ? "Inviting…" : "Invite"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
