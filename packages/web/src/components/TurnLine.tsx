import type { ActivityCounts } from "../contract";
import { stepsLabel } from "../utils/stepsLabel";
import { IconEdit, IconPanelRight, IconTerminal, IconUsers } from "./Icons";
import { Dots } from "./ui/Busy";

interface Props {
  /** What the agent does right now. Leave it out when the turn is over. */
  state?: string;
  /** The agent goes on by itself. Else it waits for the human. */
  isBusy?: boolean;
  steps: number;
  counts?: ActivityCounts;
  /** The turn has more steps than the page knows of. */
  isCut?: boolean;
  /** The work panel has its steps right now. */
  isShown?: boolean;
  /** Missing as long as there is no turn to open. */
  onOpen?: () => void;
}

/**
 * All that a conversation says about the work in a turn. It changes in its
 * place, and leads to the steps.
 */
export const TurnLine = ({
  state,
  isBusy,
  steps,
  counts,
  isCut,
  isShown,
  onOpen,
}: Props) => (
  <button
    type="button"
    className="text-btn turn-line"
    title="Show activity"
    aria-current={isShown || undefined}
    disabled={!onOpen}
    onClick={onOpen}
  >
    {isBusy && <Dots />}
    {state && <span className="agent-state">{state}</span>}
    {(steps > 0 || !state) && <span>{stepsLabel(steps, isCut)}</span>}
    {counts?.commands && (
      <Count icon={IconTerminal} name="command" n={counts.commands} />
    )}
    {counts?.changes && (
      <Count icon={IconEdit} name="file change" n={counts.changes} />
    )}
    {counts?.delegations && (
      <Count icon={IconUsers} name="delegation" n={counts.delegations} />
    )}
    <IconPanelRight size={12} />
  </button>
);

function Count({
  icon: Icon,
  name,
  n,
}: {
  icon: typeof IconTerminal;
  name: string;
  n: number;
}) {
  const label = n === 1 ? "1 " + name : n + " " + name + "s";
  return (
    <span className="turn-count" role="img" aria-label={label} title={label}>
      <Icon size={12} />
      {n}
    </span>
  );
}
