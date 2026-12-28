import type { AgentRef } from "../contract";
import { useAgentModels } from "../hooks/useAgentModels";
import type { ModelChoice } from "../hooks/useModelChoice";
import type { ModelInfo, PlannerType } from "../types";
import { IconCamera } from "./Icons";
import { Select } from "./ui/Select";

/** Whether it reads pictures, and how much of it is left. */
function ModelNote({ supportsImages, quotaInfo }: ModelInfo) {
  const left = quotaInfo?.remainingFraction ?? 1;
  return (
    <>
      {supportsImages && (
        <>
          <IconCamera size={12} />{" "}
        </>
      )}
      {left < 1 && (
        <span className="model-quota">{Math.round(left * 100)}%</span>
      )}
    </>
  );
}

/** Chooses a model of Antigravity. */
export const ModelSelect = ({
  choice: {
    list: { models, usual, failed, load },
    model,
    setModel,
  },
}: {
  choice: ModelChoice;
}) => (
  <Select
    label="Model"
    options={models.map((one) => ({
      value: one.modelOrAlias.model,
      label: one.label,
      note: <ModelNote {...one} />,
    }))}
    value={model ?? usual ?? ""}
    placeholder="Model"
    onChange={setModel}
    onRetry={failed ? load : undefined}
  />
);

interface AgentModelSelectProps {
  agent: AgentRef;
  /** Missing while the human leaves the choice to the agent. */
  value?: string;
  onChange: (model: string) => void;
  /** It goes on with a session, and Porta does not know the model of that. */
  isGoingOn?: boolean;
}

/** Chooses a model from the agent's own list. */
export function AgentModelSelect({
  agent,
  value,
  onChange,
  isGoingOn = false,
}: AgentModelSelectProps) {
  const { models, usual, failed, load } = useAgentModels(agent);
  const current = value ?? (isGoingOn ? undefined : usual);
  return (
    <Select
      label="Model"
      options={models.map(({ id, name, description }) => ({
        value: id,
        label: name,
        note: description,
      }))}
      value={current ?? ""}
      // It can be one that is not in the list.
      placeholder={current ?? "Model"}
      onChange={onChange}
      onRetry={failed ? load : undefined}
    />
  );
}

const MODES: { value: PlannerType; label: string; note: string }[] = [
  {
    value: "conversational",
    label: "Fast",
    note: "Direct, single-step responses",
  },
  {
    value: "planning",
    label: "Plan",
    note: "Multi-step structured approach",
  },
];

/** What Antigravity goes by for the next message. */
export const ModelControls = ({ choice }: { choice: ModelChoice }) => (
  <>
    <ModelSelect choice={choice} />
    <Select
      label="Planner mode"
      options={MODES}
      value={choice.mode}
      onChange={(mode) => choice.setMode(mode as PlannerType)}
    />
  </>
);
