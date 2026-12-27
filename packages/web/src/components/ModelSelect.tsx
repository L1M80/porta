import type { ModelChoice } from "../hooks/useModelChoice";
import type { ModelList } from "../hooks/useModels";
import type { ModelInfo, PlannerType } from "../types";
import { Select } from "./ui/Select";

const USUAL = "usual";
const LOAD = "load";

/** For example "Gemini 3 Pro · reads images · recommended · 40% left". */
function describe({
  label,
  supportsImages,
  isRecommended,
  quotaInfo,
}: ModelInfo): string {
  const left = quotaInfo?.remainingFraction ?? 1;
  return [
    label,
    supportsImages && "reads images",
    isRecommended && "recommended",
    left < 1 && `${left < 0.2 ? "only " : ""}${Math.round(left * 100)}% left`,
  ]
    .filter(Boolean)
    .join(" · ");
}

interface ModelSelectProps {
  list: ModelList;
  /** Missing for the one that Antigravity uses anyway. */
  value?: string | null;
  onChange: (model: string | null) => void;
  /** Lets the human leave the choice to Antigravity. */
  allowsUsual?: boolean;
  compact?: boolean;
}

/** Chooses a model of Antigravity. */
export function ModelSelect({
  list,
  value,
  onChange,
  allowsUsual = false,
  compact,
}: ModelSelectProps) {
  const options = list.models.map((model) => ({
    value: model.modelOrAlias.model,
    label: describe(model),
    short: model.label,
  }));
  const shortOf = (id?: string | null) =>
    options.find((one) => one.value === id)?.short;
  // Antigravity drops a model when a newer one takes its place.
  const isGone = list.models.length > 0 && !shortOf(value);
  if (allowsUsual) {
    const name = shortOf(list.usual);
    const usual = `As in Antigravity${name ? `: ${name}` : ""}`;
    options.unshift(option(USUAL, usual));
  }
  if (list.failed) options.push(option(LOAD, "Load the models again"));
  return (
    <Select
      label="Model"
      compact={compact}
      options={options}
      value={isGone ? USUAL : (value ?? USUAL)}
      placeholder="Model"
      onChange={(model) => {
        if (model === LOAD) list.load();
        else onChange(model === USUAL ? null : model);
      }}
    />
  );
}

const option = (value: string, label: string) => ({
  value,
  label,
  short: label,
});

const MODES: { value: PlannerType; short: string; label: string }[] = [
  {
    value: "conversational",
    short: "Fast",
    label: "Fast: direct, single-step responses",
  },
  {
    value: "planning",
    short: "Plan",
    label: "Plan: multi-step structured approach",
  },
];

interface ModeSelectProps {
  value: PlannerType;
  onChange: (mode: PlannerType) => void;
  compact?: boolean;
}

/** Chooses whether Antigravity plans before it works. */
export const ModeSelect = ({ value, onChange, compact }: ModeSelectProps) => (
  <Select
    label="Mode"
    compact={compact}
    options={MODES}
    value={value}
    onChange={(mode) => onChange(mode as PlannerType)}
  />
);

/** Both, for the next message. */
export const ModelControls = ({ choice }: { choice: ModelChoice }) => (
  <>
    <ModelSelect
      compact
      list={choice.list}
      value={choice.model}
      onChange={(model) => model && choice.setModel(model)}
    />
    <ModeSelect compact value={choice.mode} onChange={choice.setMode} />
  </>
);
