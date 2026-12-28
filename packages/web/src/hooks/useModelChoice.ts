import type { ClientSettings, PlannerType } from "../types";
import { useChoice } from "./useChoice";
import { useModels, type ModelList } from "./useModels";

/** How Antigravity goes about the next message. */
export interface ModelChoice {
  list: ModelList;
  /** Left out, it is the one that Antigravity uses anyway. */
  model?: string;
  /** What the model is called. Without the list, its ID has to do. */
  modelName?: string;
  setModel: (model: string) => void;
  mode: PlannerType;
  setMode: (mode: PlannerType) => void;
}

/** Begins with the settings, and again whenever they change. */
export function useModelChoice(
  { defaultModel, defaultPlannerType }: ClientSettings,
  isConnected: boolean,
  isInSettings: boolean,
): ModelChoice {
  const list = useModels(isConnected, isInSettings);
  const [chosen, setModel] = useChoice(defaultModel);
  const [mode, setMode] = useChoice(defaultPlannerType);
  const find = (id?: string | null) =>
    list.models.find(({ modelOrAlias }) => modelOrAlias.model === id);
  // Antigravity drops a model when a newer one takes its place.
  const isGone = list.models.length > 0 && !find(chosen);
  const model = isGone ? list.usual : (chosen ?? undefined);
  const modelName = list.models.length > 0 ? find(model)?.label : model;
  return { list, model, modelName, setModel, mode, setMode };
}
