import { useCallback, useEffect, useReducer, useState } from "react";
import { agentsApi } from "../api/threads";
import type { AgentModels, AgentRef } from "../contract";
import { agentKey } from "../utils/agents";

/** What each agent said last. It needs a moment to say it again. */
const answers = new Map<string, AgentModels>();

interface AgentModelList extends AgentModels {
  /** The agent did not say which models it has. */
  failed: boolean;
  /** Asks again. */
  load: () => void;
}

/** The models of an agent, in the words of its own list. */
export function useAgentModels({
  environmentId,
  adapterId,
}: AgentRef): AgentModelList {
  const key = agentKey({ environmentId, adapterId });
  const [, showAnswer] = useReducer((count: number) => count + 1, 0);
  const [failed, setFailed] = useState("");

  const load = useCallback(() => {
    agentsApi.models({ environmentId, adapterId }).then(
      (answer) => {
        answers.set(key, answer);
        setFailed("");
        showAnswer();
      },
      () => setFailed(key),
    );
  }, [environmentId, adapterId, key]);
  useEffect(load, [load]);

  const { models = [], usual } = answers.get(key) ?? {};
  return { models, usual, failed: failed === key, load };
}
