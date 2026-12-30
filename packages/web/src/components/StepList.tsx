import { useState, type ReactNode, type ReactElement } from "react";
import type { ApprovalRequest } from "../contract";
import { openRequest } from "../transforms/chatTurns";
import { foldCommands, type CommandStep } from "../transforms/foldCommands";
import { saidAfter } from "../transforms/livePlan";
import type { ChatEntry, ChatMessage, ChatStep } from "../types";
import { IconLock, IconTerminal } from "./Icons";
import { ItemCard } from "./ItemCards";
import { Bubble } from "./Message";
import { PlanBlock } from "./PlanBlock";
import { InfoCard, StepCard, StepToggle } from "./StepCard";
import { CopyButton } from "./ui/CopyButton";

interface Props {
  entries: ChatEntry[];
  /** Names an entry. The name stays when others come in above it. */
  idOf?: (entry: ChatEntry) => string | number;
  /** Name of the agent's machine, unless it is the one of the server. */
  machine?: string;
  /** Stands apart from its message, above what the agent has said since. */
  plan?: ChatMessage;
  /** The agent follows the plan right now. */
  isPlanLive?: boolean;
  /** A thread can attach actions to its file changes and delegations. */
  withResult?: (entry: ChatStep, card: ReactElement) => ReactElement;
}

/** Everything that an agent thought, said and did in a turn, step by step. */
export function StepList({
  entries,
  idOf = ({ stepIndex }) => stepIndex,
  machine,
  plan,
  isPlanLive,
  withResult,
}: Props) {
  /** Commands that the reader has opened. Nothing may shut them again. */
  const [opened, setOpened] = useState<ReadonlySet<string | number>>(new Set());
  const setOpen = (steps: ChatEntry[], isOpen: boolean) =>
    setOpened((known) => {
      const ids = new Set(known);
      for (const id of steps.map(idOf)) {
        if (isOpen) ids.add(id);
        else ids.delete(id);
      }
      return ids;
    });

  const command = (entry: ChatStep, isInGroup: boolean) => (
    <div
      key={idOf(entry)}
      className={isInGroup ? "step-in-group" : undefined}
      onClick={() => setOpen([entry], true)}
    >
      <ItemCard item={entry.item} machine={machine} />
    </div>
  );
  const group = (steps: CommandStep[]) => {
    const isOpen = steps.some((entry) => opened.has(idOf(entry)));
    return [
      <CommandGroup
        key={`${idOf(steps[0])}-group`}
        steps={steps}
        isOpen={isOpen}
        onToggle={(isOpen) => setOpen(steps, isOpen)}
      />,
      ...(isOpen ? steps.map((entry) => command(entry, true)) : []),
    ];
  };

  const below = plan && saidAfter(entries, plan);
  const pinnedPlan = plan?.thoughts && (
    <div
      key="plan"
      className="message assistant pinned-implementation-plan-message"
    >
      <div
        className={`chat-block message-body pinned-implementation-plan-body ${isPlanLive ? "live" : ""}`}
      >
        <PlanBlock
          thoughts={plan.thoughts}
          machine={machine}
          isLive={isPlanLive}
        />
      </div>
    </div>
  );

  // One flat list: by its name, a card keeps its state when older steps load
  // above it, when it joins a group, and when the turn ends.
  const rows = foldCommands(entries).flatMap<ReactNode>((entry) => {
    if (Array.isArray(entry)) return group(entry);
    if (entry.role === "system") {
      const { item } = entry;
      const id = idOf(entry);
      const request = openRequest(item);
      if (request)
        return <RequestNote key={id} end="Waiting for you" request={request} />;
      if (item.kind === "command") return command(entry, false);
      const card = (
        <ItemCard key={`${id}-${item.kind}`} item={item} machine={machine} />
      );
      if (
        withResult &&
        (item.kind === "subagent" || item.kind === "file_change")
      )
        return withResult(entry, card);
      return card;
    }
    const { content } = entry;
    const thoughts = entry === plan ? undefined : entry.thoughts;
    return [
      entry === below && pinnedPlan,
      (content || thoughts) && (
        <Bubble
          key={`${idOf(entry)}-said`}
          thoughts={thoughts}
          text={content}
          machine={machine}
          actions={content && <CopyButton text={content} />}
        />
      ),
    ];
  });
  if (!below) rows.push(pinnedPlan);
  return rows;
}

interface GroupProps {
  steps: CommandStep[];
  isOpen: boolean;
  onToggle: (isOpen: boolean) => void;
}

/** One line for commands that follow each other. They stand below it. */
const CommandGroup = ({ steps, isOpen, onToggle }: GroupProps) => (
  <StepCard className="command-card">
    <StepToggle
      icon={IconTerminal}
      opens="commands"
      isOpen={isOpen}
      onToggle={onToggle}
    >
      <span>{steps.length} commands</span>
      <span className="step-card-desc">
        {steps.map(({ item }) => item.command).join(" · ")}
      </span>
    </StepToggle>
  </StepCard>
);

interface RequestNoteProps {
  /** What came of it. */
  end: string;
  request: ApprovalRequest;
}

/** What an agent has asked. It gets its answer in the conversation. */
export const RequestNote = ({
  end,
  request: { title, subject },
}: RequestNoteProps) => (
  <InfoCard icon={IconLock}>
    {end}: {title} {subject && <code>{subject}</code>}
  </InfoCard>
);
