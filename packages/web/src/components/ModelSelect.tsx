import type { AgentRef } from "../contract";
import { useAgentModels } from "../hooks/useAgentModels";
import type { ModelChoice } from "../hooks/useModelChoice";
import type { ModelList } from "../hooks/useModels";
import type { ModelInfo, PlannerType } from "../types";
import { IconCamera } from "./Icons";
import { Select } from "./ui/Select";

const USUAL = "usual";
/** Stands in the list when the agent did not say which models it has. */
const LOAD_AGAIN = { value: "load", label: "Load the models again" };

/** Whether it reads pictures, and how much of it is left. */
function ModelNote({ supportsImages, quotaInfo }: ModelInfo) {
  const left = quotaInfo?.remainingFraction ?? 1;
  return (
    <>
      {supportsImages && <IconCamera size={12} />}
      {left < 1 && (
        <strong className={left < 0.2 ? "low" : ""}>
          {Math.round(left * 100)}%
        </strong>
      )}
    </>
  );
}

interface ModelSelectProps {
  list: ModelList;
  /** Missing for the one that Antigravity uses anyway. */
  value?: string | null;
  onChange: (model: string | null) => void;
  /** Lets the human leave the choice to Antigravity. */
  allowsUsual?: boolean;
}

/** Chooses a model for a chat with Antigravity, or for all of them. */
export function ModelSelect({
  list: { models, usual, failed, load },
  value,
  onChange,
  allowsUsual = false,
}: ModelSelectProps) {
  const nameOf = (id?: string | null) =>
    models.find(({ modelOrAlias }) => modelOrAlias.model === id)?.label;
  // Antigravity drops a model when a newer one takes its place.
  const isGone = models.length > 0 && !nameOf(value);
  return (
    <Select
      label="Model"
      options={[
        ...(allowsUsual
          ? [{ value: USUAL, label: "As in Antigravity", note: nameOf(usual) }]
          : []),
        ...models.map((model) => ({
          value: model.modelOrAlias.model,
          label: model.label,
          note: <ModelNote {...model} />,
        })),
        ...(failed ? [LOAD_AGAIN] : []),
      ]}
      value={isGone ? USUAL : (value ?? USUAL)}
      placeholder="Model"
      onChange={(model) => {
        if (model === LOAD_AGAIN.value) load();
        else onChange(model === USUAL ? null : model);
      }}
    />
  );
}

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
      options={[
        ...models.map(({ id, name, description }) => ({
          value: id,
          label: name,
          note: description,
        })),
        ...(failed ? [LOAD_AGAIN] : []),
      ]}
      value={current ?? ""}
      // It can be one that is not in the list.
      placeholder={current ?? "Model"}
      onChange={(model) => {
        if (model === LOAD_AGAIN.value) load();
        else onChange(model);
      }}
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

interface ModeSelectProps {
  value: PlannerType;
  onChange: (mode: PlannerType) => void;
}

/** Chooses whether Antigravity plans before it works. */
export const ModeSelect = ({ value, onChange }: ModeSelectProps) => (
  <Select
    label="Mode"
    options={MODES}
    value={value}
    onChange={(mode) => onChange(mode as PlannerType)}
  />
);

/** Both, for the next message. */
export const ModelControls = ({ choice }: { choice: ModelChoice }) => (
  <>
    <ModelSelect
      list={choice.list}
      value={choice.model}
      onChange={(model) => model && choice.setModel(model)}
    />
    <ModeSelect value={choice.mode} onChange={choice.setMode} />
  </>
);
