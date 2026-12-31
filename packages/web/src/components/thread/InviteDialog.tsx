import { useMemo, useState, type FormEvent } from "react";
import type {
  AccessLevel,
  AgentInvite,
  AgentRef,
  NativeSession,
  ShareSelection,
} from "../../contract";
import { useAction } from "../../hooks/useAction";
import type { AgentDirectory } from "../../hooks/useAgentDirectory";
import { useIsMounted } from "../../hooks/useIsMounted";
import { useNewAccess } from "../../hooks/useNewAccess";
import { foldersOn } from "../../transforms/projectFolders";
import { NO_PROJECT } from "../../transforms/sidebarEntries";
import type { ThreadState } from "../../transforms/threadState";
import { findAgent, isSameAgent, sessionKey } from "../../utils/agents";
import { AccessSelect } from "../AccessSelect";
import { AgentSelect } from "../AgentSelect";
import { FolderSelect } from "../FolderSelect";
import { AgentModelSelect } from "../ModelSelect";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { Problem } from "../ui/Problem";
import { Select } from "../ui/Select";
import { ShareChoice } from "./ShareChoice";

interface Props {
  directory: AgentDirectory;
  /** The name of the project that the chat is about. */
  project?: string;
  /** Who takes part or did so before, and in which folder. */
  others: (AgentRef & Pick<AgentInvite, "nativeSessionId" | "cwd">)[];
  /** What was said before, for the agent to read. A new chat has nothing yet. */
  history?: { state: ThreadState; onLoadOlder: () => void };
  onInvite: (invite: AgentInvite, share: ShareSelection) => Promise<unknown>;
  onClose: () => void;
}

/** Adds an agent to a chat, and decides what it gets to read. */
export function InviteDialog({
  directory,
  project,
  others: present,
  history,
  onInvite,
  onClose,
}: Props) {
  const { environments, sessions } = directory;
  const [agent, setAgent] = useState<AgentRef>();
  const [session, setSession] = useState<NativeSession>();
  const [folder, setFolder] = useState("");
  const [chosenAccess, setAccess] = useState<AccessLevel>();
  const [model, setModel] = useState<string>();
  const [effort, setEffort] = useState<string>();
  const [share, setShare] = useState<ShareSelection>({
    mode: history ? "thread" : "none",
  });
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
  const alreadyChosen = (one: NativeSession) =>
    present.some(
      (other) =>
        isSameAgent(other, one) &&
        other.nativeSessionId === one.nativeSessionId,
    );
  const fromHere = history ? free.filter(alreadyChosen) : [];
  const others = free.filter((one) => !alreadyChosen(one));
  const inProject = others.filter((one) => one.project?.name === project);
  const elsewhere = others.filter((one) => !inProject.includes(one));

  const choose = (next: AgentRef) => {
    if (agent && isSameAgent(agent, next)) return;
    setAgent(next);
    setSession(undefined);
    setShare({ mode: history ? "thread" : "none" });
    setAccess(undefined);
    setModel(undefined);
    setEffort(undefined);
    // An agent works where the others on its machine already do.
    const neighbor = present.find(
      (other) => other.environmentId === next.environmentId && other.cwd,
    );
    const known = foldersOn(next.environmentId, directory);
    setFolder(
      neighbor?.cwd ?? known.find(({ name }) => name === project)?.path ?? "",
    );
  };
  const info = agent && findAgent(environments, agent)?.agent;
  const access = useNewAccess(info, chosenAccess);

  const invite = (event: FormEvent) => {
    event.preventDefault();
    if (!agent) return;
    void run(async () => {
      await onInvite(
        {
          ...agent,
          ...(session
            ? { nativeSessionId: session.nativeSessionId }
            : { cwd: folder }),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          access,
        },
        share,
      );
      if (isMounted()) onClose();
    });
  };

  const optionsOf = (some: NativeSession[], group: string) =>
    some.map(({ nativeSessionId, title }) => ({
      value: nativeSessionId,
      label: title,
      group,
    }));

  const sessionPicker = (
    <Field label="Session">
      <Select
        label="Session"
        options={[
          { value: "", label: "New session" },
          ...optionsOf(fromHere, "From this thread"),
          ...optionsOf(inProject, project ? `In ${project}` : NO_PROJECT),
          ...optionsOf(elsewhere, "Other projects"),
        ]}
        value={session?.nativeSessionId ?? ""}
        onChange={(id) => {
          setSession(free.find((one) => one.nativeSessionId === id));
          if (!model) setEffort(undefined);
        }}
      />
      {session ? (
        <p className="hint">
          The agent continues this session without adding its history to the
          thread.
        </p>
      ) : history ? (
        <p className="hint">
          The agent joins this thread without continuing another chat.
        </p>
      ) : null}
    </Field>
  );

  return (
    <Dialog
      title={history ? "Invite to this thread" : "Invite an agent"}
      isForm
      onClose={onClose}
    >
      <form onSubmit={invite}>
        {history && (
          <div className="invite-destination">
            <p className="one-line" title={history.state.thread.title}>
              {history.state.thread.title}
            </p>
            <p className="hint">
              {share.mode === "thread"
                ? "Shares this thread’s messages, not private chats."
                : share.mode === "none"
                  ? "No earlier messages will be shared."
                  : share.mode === "all"
                    ? "Shares all earlier messages, including private chats."
                    : `Shares only the selected messages (${share.messageIds.length}).`}
            </p>
          </div>
        )}
        <Field label="Agent">
          <AgentSelect
            environments={environments}
            value={agent}
            onChange={choose}
          />
        </Field>
        {agent && (
          <>
            {!history && sessionPicker}
            {!session && (
              <Field label="Workspace">
                <FolderSelect
                  key={agent.environmentId}
                  folders={folders}
                  value={folder}
                  onChange={setFolder}
                />
              </Field>
            )}
            <Field label="Access">
              <AccessSelect agent={info} value={access} onChange={setAccess} />
            </Field>
            <Field label="Model">
              <div className="field-row">
                <AgentModelSelect
                  agent={agent}
                  value={model}
                  onChange={(next) => {
                    setModel(next);
                    setEffort(undefined);
                  }}
                  effort={effort}
                  onEffortChange={setEffort}
                  isGoingOn={!!session}
                />
              </div>
            </Field>
            {history && (
              <details className="invite-options">
                <summary>
                  Session and history
                  {session && (
                    <span className="one-line" title={session.title}>
                      {session.title}
                    </span>
                  )}
                </summary>
                {sessionPicker}
                {history.state.messages.length > 0 && (
                  <ShareChoice
                    value={share}
                    onChange={setShare}
                    messages={history.state.messages}
                    participants={history.state.thread.participants}
                    hasMore={history.state.hasMoreMessages}
                    onLoadOlder={history.onLoadOlder}
                  />
                )}
              </details>
            )}
          </>
        )}
        {problem && <Problem>{problem}</Problem>}
        <div className="modal-actions">
          <button
            type="button"
            className="modal-btn modal-btn-secondary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="modal-btn modal-btn-primary"
            disabled={!agent || busy || (!session && !folder.trim())}
          >
            {busy ? "Inviting…" : "Invite"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
