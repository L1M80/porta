import { stepsLabel } from "../utils/stepsLabel";
import { IconPanelRight } from "./Icons";
import { Dots } from "./ui/Busy";

interface Props {
  /** What the agent does right now. Leave it out when the turn is over. */
  state?: string;
  /** The agent goes on by itself. Else it waits for the human. */
  isBusy?: boolean;
  steps: number;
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
    <IconPanelRight size={12} />
  </button>
);
