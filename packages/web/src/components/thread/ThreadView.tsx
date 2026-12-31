import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  driverOf,
  roleOf,
  turnAccess,
} from "../../../../proxy/src/access-options.js";
import { followUpTargets } from "../../../../proxy/src/hub/follow-up.js";
import { isInThread, threadOutbox } from "../../api/outboxes";
import { threadsApi } from "../../api/threads";
import type {
  Message,
  Participant,
  PostMessageRequest,
  UpdateParticipantRequest,
} from "../../contract";
import { useAction } from "../../hooks/useAction";
import { useAddress } from "../../hooks/useAddress";
import type { AgentDirectory } from "../../hooks/useAgentDirectory";
import { useChatNotifications } from "../../hooks/useChatNotifications";
import { useDraft } from "../../hooks/useDraft";
import { useDraftText } from "../../hooks/useDraftText";
import type { ImagePicker } from "../../hooks/useImagePicker";
import { useOutbox } from "../../hooks/useOutbox";
import { useThread } from "../../hooks/useThread";
import { isMobile, useViewport } from "../../hooks/useViewport";
import { ACTIVITY, useWorkPanel } from "../../hooks/useWorkPanel";
import { stateOfRun } from "../../transforms/agentState";
import { newsOfThread } from "../../transforms/chatNews";
import {
  allBelowMinimum,
  goesOn,
  isReadingAlong,
  openQuestion,
} from "../../transforms/discussion";
import {
  deliveryFor,
  groupModeOf,
  mentionedIn,
  suggestRecipients,
  type GroupMode,
} from "../../transforms/recipients";
import { activeAgents, liveRuns } from "../../transforms/threadTimeline";
import { currentTurn } from "../../transforms/threadWork";
import { findAgent, LOCAL_ANTIGRAVITY } from "../../utils/agents";
import { messagePreview } from "../../utils/messagePreview";
import { AccessSelect } from "../AccessSelect";
import { ChatArea, type ChatAreaHandle } from "../ChatArea";
import { Composer } from "../Composer";
import { IconPlus, IconUsers } from "../Icons";
import { AgentModelSelect } from "../ModelSelect";
import { OutgoingMessages } from "../OutgoingMessages";
import { PageHeader } from "../PageHeader";
import { IconButton } from "../ui/IconButton";
import { PageState } from "../ui/PageState";
import { Problem } from "../ui/Problem";
import { Select } from "../ui/Select";
import { DiscussionBar } from "./DiscussionBar";
import { InviteDialog } from "./InviteDialog";
import { Recipients } from "./Recipients";
import { ThreadDetails } from "./ThreadDetails";
import { ThreadWork } from "./ThreadWork";
import { Timeline } from "./Timeline";

interface Props {
  threadId: string;
  /** The project in the address of the page. */
  project?: string;
  directory: AgentDirectory;
  browserNotificationsEnabled: boolean;
  picker: ImagePicker;
  /** Opens the invitation at once, for a chat that becomes a thread. */
  startsWithInvite?: boolean;
  onMenuToggle: () => void;
  /** The list of threads is out of date. */
  onChanged: () => void;
}

const NO_MESSAGES: Message[] = [];
type Delivery = "queue" | NonNullable<PostMessageRequest["followUp"]>["mode"];

/** One shared thread: what was said, who takes part, and a place to write. */
export function ThreadView({
  threadId,
  project,
  directory,
  browserNotificationsEnabled,
  picker,
  startsWithInvite = false,
  onMenuToggle,
  onChanged,
}: Props) {
  const { state, problem, ended, loadOlder } = useThread(
    threadId,
    browserNotificationsEnabled,
  );
  const { seq, messages = NO_MESSAGES } = state ?? {};
  const hasArrived = useMemo(
    () => (seq === undefined ? undefined : isInThread(messages, seq)),
    [messages, seq],
  );
  const outgoing = useOutbox(threadOutbox, threadId, hasArrived);
  const { draftText, handleDraftChange } = useDraftText(threadId);
  const draft = useDraft(draftText, handleDraftChange, picker);
  const { input } = draft;
  const mobile = useViewport(isMobile);
  const [dialog, setDialog] = useState<"invite" | "details" | null>(
    startsWithInvite ? "invite" : null,
  );
  const [
    {
      reply,
      replySource,
      chosen,
      chosenMode,
      byMention = [],
      everyone,
      whoever,
      parallel,
      volunteers,
    },
    changeAddress,
  ] = useAddress(threadId, draftText !== "" || picker.images.length > 0);
  const { problem: actionProblem, run: act } = useAction();
  // A permission change can still be in flight after the settings close.
  const accessChange = useAction();
  const area = useRef<ChatAreaHandle>(null);
  const work = useWorkPanel(
    area,
    () => (state ? currentTurn(state) : undefined),
    (tab) =>
      tab === ACTIVITY ||
      (tab === "tasks" && !!state?.tasks) ||
      (tab === "artifacts" && !!state?.artifacts),
  );
  const [goalCommand, setGoalCommand] = useState<string>();
  const [delivery, setDelivery] = useState<{ group: string; mode: Delivery }>();

  /** The thread can hear of a new agent a moment after the dialog. */
  const [invited, setInvited] = useState<Participant>();
  const known = state?.thread.participants;
  const participants = useMemo(() => {
    const isKnown = known?.some(({ id }) => id === invited?.id);
    return [...(known ?? []), ...(invited && !isKnown ? [invited] : [])];
  }, [known, invited]);
  const agents = useMemo(() => activeAgents(participants), [participants]);
  const working = useMemo(() => liveRuns(state?.runs ?? {}), [state?.runs]);
  const isWorking = working.length > 0 || (!!state && goesOn(state));
  const news = useMemo(
    () => (state ? newsOfThread(state) : undefined),
    [state],
  );
  useChatNotifications({
    id: threadId,
    news,
    isRunning: isWorking,
    enabled: browserNotificationsEnabled,
  });

  const status = [state?.thread.title, working.map((run) => run.status)].join();
  useEffect(() => {
    if (state) onChanged();
    // Only what the list of threads shows matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, onChanged]);

  const onReply = useCallback(
    ({ id, authorId, taskId }: Message, quote?: string) => {
      changeAddress({
        reply: { messageId: id, ...(quote ? { quote } : {}) },
        replySource: { authorId, taskId },
      });
      input.current?.focus();
    },
    [input, changeAddress],
  );
  const onShare = useCallback(
    (participant: Participant, { id }: Message) =>
      void act(() => threadsApi.share(threadId, participant.id, [id])),
    [act, threadId],
  );

  if (!state || ended) {
    return (
      <ThreadWork
        threadId={threadId}
        state={null}
        environments={directory.environments}
        work={work}
      >
        <PageHeader
          title={state?.thread.title ?? "Thread"}
          // The address of a thread that does not exist can name any project.
          project={ended ? undefined : project}
          onMenuToggle={onMenuToggle}
        />
        <PageState
          kind={problem ? "problem" : "loading"}
          text={problem ?? undefined}
        />
      </ThreadWork>
    );
  }

  const nameOf = (id: string) =>
    participants.find((person) => person.id === id)?.name ?? "";
  const hasLeft = (id: string) =>
    participants.some((person) => person.id === id && person.leftAt);
  const original = messages.find(({ id }) => id === reply?.messageId);
  const repliedTo = original ?? replySource;
  const { discussion } = state.thread;
  const isOpen = discussion?.open && discussion.status === "active";
  const suggested = suggestRecipients(draftText, agents, messages, {
    repliedTo,
    openSince: isOpen ? discussion.startedAt : undefined,
  });
  // Group choices outrank the Driver and live-work suggestions. A
  // mention or reply addresses just that message, not the next one.
  const mentions = mentionedIn(draftText, agents);
  const choice = [
    ...(chosen?.filter((id) => !hasLeft(id)) ?? []),
    ...byMention.filter((id) => mentions.includes(id)),
  ];
  const groupChoice = (ids: string[], mode: GroupMode = "everyone") => ({
    everyone: ids.length > 1 && ids.length === agents.length ? ids : undefined,
    whoever: isOpen && !ids.length ? agents.map(({ id }) => id) : undefined,
    ...deliveryFor(mode),
  });
  // Everyone is a direct request even when discussion is off. Only
  // Whoever needs an open discussion in order to receive an answer.
  const members = everyone ?? (isOpen ? whoever : undefined);
  const sameGroup =
    members?.length === agents.length &&
    agents.every(({ id }) => members.includes(id));
  // An explicit empty list can override a mention. Never carry it over
  // from Whoever to Nobody (a silent note) when the discussion pauses.
  const emptyChoice =
    chosen?.length === 0 && agents.length > 1 && (!whoever || sameGroup);
  const driver = driverOf(agents);
  const directWork = working.filter(
    (r) =>
      !r.automatic && !r.bid && !r.stopRequestedAt && r.status !== "queued",
  );
  const recipients =
    choice.length > 0 || emptyChoice
      ? choice
      : sameGroup && !reply && !mentions.length
        ? (everyone ?? [])
        : isOpen && !suggested.length && directWork.length === 1
          ? [directWork[0].participantId]
          : suggested;
  const defaultMode = sameGroup
    ? groupModeOf({ parallel, volunteers })
    : "everyone";
  const groupMode =
    recipients.length > 1 && recipients.length === agents.length
      ? (chosenMode ??
        (!choice.length && mentions.length > 1 ? "parallel" : defaultMode))
      : "everyone";
  const toAnybody = isOpen && !recipients.length;
  const targets =
    groupMode === "volunteers"
      ? []
      : followUpTargets(
          working,
          messages,
          toAnybody ? agents.map(({ id }) => id) : recipients,
          repliedTo?.taskId,
          toAnybody,
          driver?.id,
        );
  const runIds = targets.map(({ run }) => run.id);
  const group = (toAnybody ? "open:" : "") + runIds.join(",");
  const liveIds = targets.filter((t) => t.canSteer).map(({ run }) => run.id);
  const mode =
    delivery?.group === group && (delivery.mode !== "steer" || liveIds.length)
      ? delivery.mode
      : liveIds.length
        ? "steer"
        : "queue";
  const isReading =
    working.length > 0 && working.every((run) => isReadingAlong(state, run));
  const withoutLevels: string[] = [];
  const autoReviewers: string[] = [];
  const delegated: string[] = [];
  for (const { agent, name, id } of agents) {
    const found = findAgent(directory.environments, agent!);
    const levels = found?.agent.capabilities.accessLevels;
    if (levels?.length === 0) withoutLevels.push(name);
    const access = turnAccess(agent!, levels, { role: roleOf(id, driver) });
    if (access === "auto") autoReviewers.push(name);
    if (access === "full") delegated.push(name);
  }
  const question = working.length === 0 ? openQuestion(state) : undefined;

  const stateOf = (agent: Participant) => {
    const run = working.find(({ participantId }) => participantId === agent.id);
    return run && stateOfRun(state, run);
  };

  const write = (text: string) => {
    if (chosen) {
      // Completing @codex-2 must not also ask @codex just because the
      // shorter handle was complete for a moment.
      const next = mentionedIn(text, agents);
      const kept = byMention.filter((id) => next.includes(id));
      const before = new Set([...chosen, ...mentions, ...kept]);
      const added = next.filter((id) => !before.has(id));
      if (added.length || kept.length !== byMention.length)
        changeAddress({ byMention: [...kept, ...added] });
    }
    handleDraftChange(text);
  };
  const goalDraft = agents.length > 1 && /^\/goal(?:\s|$)/.test(draftText);
  const goalProblem =
    goalDraft && (reply || picker.images.length)
      ? "For /goal, remove attachments and replies or send them separately."
      : undefined;
  const send = () => {
    if (goalDraft) {
      if (!goalProblem) setGoalCommand(draftText);
      return;
    }
    draft.send(
      (message) => {
        void threadOutbox.send(threadId, {
          ...message,
          to: recipients,
          ...deliveryFor(groupMode),
          ...(runIds.length > 0 && mode !== "queue"
            ? {
                followUp: { mode, runIds: mode === "steer" ? liveIds : runIds },
              }
            : {}),
          ...(reply ? { replyTo: reply } : {}),
        });
        changeAddress({
          reply: undefined,
          chosen: undefined,
          // Whoever can also have been the default without a menu click.
          ...(isOpen && !recipients.length && !sameGroup
            ? groupChoice(recipients)
            : {}),
        });
        setDelivery(undefined);
      },
      { asPixels: true },
    );
  };
  const edit = (request: PostMessageRequest) => {
    draft.putBack(request);
    changeAddress({
      ...(request.replyTo && { reply: request.replyTo }),
      chosen: request.to,
      chosenMode: groupModeOf(request),
    });
  };

  const only = agents.length === 1 ? agents[0] : undefined;
  const change = (request: UpdateParticipantRequest, update = act) =>
    void update(() =>
      threadsApi.updateParticipant(threadId, only!.id, request),
    );

  const warning = problem ?? actionProblem ?? goalProblem;
  return (
    <ThreadWork
      threadId={threadId}
      state={state}
      environments={directory.environments}
      work={work}
      onQuote={(id, quote) => {
        changeAddress({ chosen: [id], reply: undefined });
        setDelivery(undefined);
        handleDraftChange(
          (draftText ? draftText + "\n\n" : "") + quote + "\n\n",
        );
        if (work.isModal) work.close();
        requestAnimationFrame(() => input.current?.focus());
      }}
    >
      <PageHeader
        title={state.thread.title}
        agents={agents.map((participant) => ({
          id: participant.id,
          name: participant.name,
          adapterId: participant.agent!.adapterId,
          state: stateOf(participant),
        }))}
        project={project}
        work={work}
        onMenuToggle={onMenuToggle}
      >
        <IconButton
          className="sidebar-icon-btn"
          icon={<IconUsers size={16} />}
          label="Participants and settings"
          onClick={() => setDialog("details")}
        />
        <button
          type="button"
          className="main-header-btn"
          onClick={() => setDialog("invite")}
        >
          <IconPlus size={12} /> Invite
        </button>
      </PageHeader>
      <ChatArea
        ref={area}
        count={
          messages.length + Object.keys(state.runs).length + outgoing.length
        }
        hasMore={state.hasMoreMessages}
        loadOlder={loadOlder}
      >
        <Timeline
          state={state}
          environments={directory.environments}
          onReply={onReply}
          onShare={onShare}
          shownRun={work.tab === ACTIVITY ? work.turn : undefined}
          onShowRun={work.showTurn}
        />
        <OutgoingMessages
          messages={outgoing}
          onSendAgain={(request) => void threadOutbox.send(threadId, request)}
          // Pictures on their way out leave the composer as a whole.
          onEdit={picker.isPreparing ? undefined : edit}
          onDiscard={({ clientMessageId }) =>
            threadOutbox.discard(threadId, clientMessageId)
          }
        />
      </ChatArea>
      <Composer
        draft={{ ...draft, setText: write }}
        mentionable={agents}
        isWaiting={accessChange.busy}
        onSend={send}
        placeholder={
          agents.length === 0
            ? "No agent is in this thread. Write a note, or invite one."
            : undefined
        }
        above={
          <>
            {warning && <Problem>{warning}</Problem>}
            {dialog !== "details" && accessChange.problem && (
              <Problem>{accessChange.problem}</Problem>
            )}
            {agents.length > 1 && (
              <DiscussionBar
                threadId={threadId}
                initialGoal={goalCommand?.slice(5).trim()}
                onCloseGoal={(started) => {
                  if (started && draftText === goalCommand)
                    handleDraftChange("");
                  setGoalCommand(undefined);
                }}
                discussion={discussion}
                openQuestion={
                  question && {
                    from: nameOf(question.from),
                    to: nameOf(question.to),
                  }
                }
                isWorking={isWorking}
                belowMinimum={allBelowMinimum(state)}
                listeners={
                  isReading
                    ? working.map(({ participantId }) => nameOf(participantId))
                    : []
                }
                withoutLevels={withoutLevels}
                autoReviewers={autoReviewers}
                delegated={delegated}
                driver={driver?.name}
                hasAntigravity={agents.some(
                  ({ agent }) =>
                    agent!.adapterId === LOCAL_ANTIGRAVITY.adapterId,
                )}
              />
            )}
            {!!targets.length && !goalDraft && (
              <div
                className="discussion-bar"
                role="region"
                aria-label="Follow-up"
              >
                <Select
                  label="Follow-up delivery"
                  value={mode}
                  onChange={(value) =>
                    setDelivery({ group, mode: value as Delivery })
                  }
                  options={[
                    ...(liveIds.length
                      ? [{ value: "steer", label: "Add to current work" }]
                      : []),
                    {
                      value: "queue",
                      label: toAnybody
                        ? "Next turn only"
                        : "Queue for next turn",
                    },
                    ...(toAnybody
                      ? []
                      : [{ value: "interrupt", label: "Stop and continue" }]),
                  ]}
                />
                <span className="discussion-text">
                  {mode === "interrupt"
                    ? `Stop ${targets.map(({ run }) => nameOf(run.participantId)).join(", ")} on send. Changes are not undone.`
                    : mode === "queue"
                      ? toAnybody
                        ? "No live updates. Replies stay optional."
                        : "Current work will finish first."
                      : targets
                          .map(
                            ({ run, canSteer }) =>
                              `${nameOf(run.participantId)}: ${canSteer ? "live" : "next turn"}`,
                          )
                          .join(" · ")}
                </span>
              </div>
            )}
          </>
        }
        reply={
          // A quote goes out even if its message is not on the page.
          reply && {
            author: repliedTo
              ? nameOf(repliedTo.authorId)
              : "An earlier message",
            preview: reply.quote ?? (original ? messagePreview(original) : ""),
          }
        }
        onCancelReply={() => changeAddress({ reply: undefined })}
        stopLabel={
          isOpen && !(driver && discussion.goal)
            ? "Stop current replies without pausing the discussion"
            : discussion?.status === "active"
              ? "Stop current replies and pause the discussion"
              : undefined
        }
        onStop={
          working.length > 0
            ? () =>
                void act(() =>
                  Promise.all(
                    working.map(({ id }) => threadsApi.cancelRun(threadId, id)),
                  ),
                )
            : undefined
        }
      >
        {only ? (
          <>
            <AgentModelSelect
              agent={only.agent!}
              value={only.agent!.model}
              onChange={(model) => change({ model })}
              effort={only.agent!.effort}
              onEffortChange={(effort) => change({ effort: effort ?? null })}
              isGoingOn={!!only.agent!.joinedAfterTurn}
            />
            {!mobile && (
              <AccessSelect
                agent={findAgent(directory.environments, only.agent!)?.agent}
                value={only.agent!.access}
                disabled={accessChange.busy}
                onChange={(access) => change({ access }, accessChange.run)}
              />
            )}
          </>
        ) : (
          <Recipients
            agents={agents}
            value={recipients}
            mode={groupMode}
            onChange={(ids, mode) =>
              changeAddress({
                ...groupChoice(ids, mode),
                chosen:
                  ((isOpen && !ids.length) || mode === "volunteers") &&
                  !reply &&
                  !mentions.length
                    ? undefined
                    : ids,
              })
            }
            isOpen={isOpen}
          />
        )}
      </Composer>
      {dialog === "invite" && (
        <InviteDialog
          directory={directory}
          project={state.thread.project?.name}
          others={participants.flatMap(({ agent }) => agent ?? [])}
          history={{ state, onLoadOlder: () => void act(loadOlder) }}
          onInvite={async (invite, share) => {
            const { participant } = await threadsApi.invite(threadId, {
              ...invite,
              share,
            });
            setInvited(participant);
            changeAddress({ chosen: undefined });
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "details" && (
        <ThreadDetails
          thread={state.thread}
          environments={directory.environments}
          accessChange={accessChange}
          onInvite={() => setDialog("invite")}
          onClose={() => setDialog(null)}
        />
      )}
    </ThreadWork>
  );
}
