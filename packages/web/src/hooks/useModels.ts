import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { ModelInfo } from "../types";

const ATTEMPTS = 3;

export interface ModelList {
  models: ModelInfo[];
  /** The one that Antigravity's own list starts with. */
  usual?: string;
  /** Antigravity did not say which models it has. */
  failed: boolean;
  /** Asks again. */
  load: () => void;
}

/**
 * The models of Antigravity. Asks again when it is there after all, and when the
 * settings open or close: the page can stay open for days.
 */
export function useModels(
  isConnected: boolean,
  isInSettings: boolean,
): ModelList {
  const [answer, setAnswer] = useState<Answer>({ models: [] });
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    void askForModels().then((found) => {
      if (found) setAnswer(found);
      setFailed(!found);
    });
  }, []);
  useEffect(load, [load, isInSettings]);
  useEffect(() => {
    if (isConnected && failed) load();
  }, [isConnected, failed, load]);

  return { ...answer, failed, load };
}

type Answer = Pick<ModelList, "models" | "usual">;

async function askForModels(): Promise<Answer | undefined> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const { clientModelConfigs: models = [], defaultOverrideModelConfig } =
        await api.models();
      const usual =
        defaultOverrideModelConfig ??
        models.find(({ isRecommended }) => isRecommended);
      return { models, usual: usual?.modelOrAlias.model };
    } catch {
      if (attempt < ATTEMPTS) await pause(1000 * attempt);
    }
  }
  return undefined;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
