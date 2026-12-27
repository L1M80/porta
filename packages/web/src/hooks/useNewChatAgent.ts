import { useMemo, useState } from "react";
import type { AgentRef, EnvironmentInfo } from "../contract";
import { findAgent, LOCAL_ANTIGRAVITY, whyUnavailable } from "../utils/agents";
import { placeStore } from "./useDraftText";

function suggestAgent(
  environments: EnvironmentInfo[],
  chosen: AgentRef | undefined,
): AgentRef {
  // Until the list of agents is here, the choice counts as it is.
  if (chosen && (environments.length === 0 || findAgent(environments, chosen)))
    return chosen;

  const all = environments.flatMap(({ id: environmentId, agents }) =>
    agents.map(({ adapterId }) => ({ environmentId, adapterId })),
  );
  const agents = [LOCAL_ANTIGRAVITY, ...all].filter((agent) =>
    findAgent(environments, agent),
  );
  const isReady = (agent: AgentRef) => !whyUnavailable(environments, agent);
  // One that cannot be asked at least says why.
  return agents.find(isReady) ?? agents[0] ?? LOCAL_ANTIGRAVITY;
}

interface Options {
  environments: EnvironmentInfo[];
  /** The agent of the last new chat. */
  chosen?: AgentRef;
  /** Whether a new chat has a draft. Undefined while another chat is open. */
  isWriting?: boolean;
  /** Keeps the choice for the next time. */
  onChoose: (agent: AgentRef) => void;
}

/**
 * The agent for a new chat. A message that is being written stays with its
 * agent, whatever becomes of the others.
 */
export function useNewChatAgent({
  environments,
  chosen,
  isWriting,
  onChoose,
}: Options): [AgentRef, (agent: AgentRef) => void] {
  const suggested = useMemo(
    () => suggestAgent(environments, chosen),
    [environments, chosen],
  );
  const [draftAgent, setDraftAgent] = useState(() => placeStore.get()?.agent);
  const agent = draftAgent ?? suggested;
  // Somebody can begin to write before the list of agents is there.
  const keepsAgent = isWriting && (!!draftAgent || environments.length > 0);
  if (keepsAgent !== undefined && keepsAgent !== !!draftAgent) {
    setDraftAgent(keepsAgent ? agent : undefined);
  }
  const choose = (next: AgentRef) => {
    if (draftAgent) setDraftAgent(next);
    onChoose(next);
  };
  return [agent, choose];
}
