/** Names and looks up an agent on a machine, or a session of it. */

import { usualAccess } from "../../../proxy/src/access-options.js";
import type {
  AccessLevel,
  AgentInfo,
  AgentRef,
  EnvironmentInfo,
  SessionRef,
} from "../contract";

/** Chats with it keep their own page, for example with plan mode. */
export const LOCAL_ANTIGRAVITY: AgentRef = {
  environmentId: "local",
  adapterId: "antigravity",
};

/** Its name, also with a server that lists no agents. */
export const ANTIGRAVITY = "Antigravity";

export const agentKey = ({ environmentId, adapterId }: AgentRef): string =>
  `${environmentId}/${adapterId}`;

export const sessionKey = (session: SessionRef): string =>
  `${agentKey(session)}/${session.nativeSessionId}`;

export const isSameAgent = (a: AgentRef, b: AgentRef): boolean =>
  agentKey(a) === agentKey(b);

interface FoundAgent {
  environment: EnvironmentInfo;
  agent: AgentInfo;
}

export function findAgent(
  environments: EnvironmentInfo[],
  ref: AgentRef,
): FoundAgent | undefined {
  const environment = environments.find(({ id }) => id === ref.environmentId);
  const agent = environment?.agents.find(
    ({ adapterId }) => adapterId === ref.adapterId,
  );
  return environment && agent && { environment, agent };
}

/** Use one short name on the button, but keep the agent's own name in the list. */
export function accessChoices(agent: AgentInfo | undefined) {
  return (agent?.capabilities.accessLevels ?? []).map((option) =>
    option.level === "auto" && option.name !== "Auto"
      ? {
          ...option,
          name: "Auto",
          description: `${option.name} · ${option.description}`,
        }
      : option,
  );
}

/** What the human lets an agent do. It starts with what is usual for the agent. */
export function accessFor(
  agent: AgentInfo | undefined,
  chosen?: AccessLevel,
): AccessLevel {
  const levels = agent?.capabilities.accessLevels ?? [];
  return chosen && levels.some(({ level }) => level === chosen)
    ? chosen
    : usualAccess(levels);
}

/** Everybody but the Antigravity next to the server. */
const otherAgents = (environments: EnvironmentInfo[]): AgentRef[] =>
  environments
    .flatMap(({ id: environmentId, agents }) =>
      agents.map(({ adapterId }) => ({ environmentId, adapterId })),
    )
    .filter((ref) => !isSameAgent(ref, LOCAL_ANTIGRAVITY));

/** Whether there is a choice besides Antigravity next to the server. */
export const hasOtherAgents = (environments: EnvironmentInfo[]): boolean =>
  otherAgents(environments).length > 0;

/** The agent for a new chat: Antigravity, unless Porta does not have it. */
export function usualAgent(environments: EnvironmentInfo[]): AgentRef {
  if (environments.length === 0 || findAgent(environments, LOCAL_ANTIGRAVITY))
    return LOCAL_ANTIGRAVITY;
  const others = otherAgents(environments);
  // One that cannot be asked at least says why.
  return (
    others.find((ref) => !whyUnavailable(environments, ref)) ??
    others[0] ??
    LOCAL_ANTIGRAVITY
  );
}

/** A new folder need not be open in an Antigravity window. */
export function localFolderAgent(environments: EnvironmentInfo[]): AgentRef {
  const local = environments.filter(({ id }) => id === "local");
  return (
    otherAgents(local).find((ref) => !whyUnavailable(local, ref)) ??
    usualAgent(local)
  );
}

/** Whether one of them could answer right now. */
export const canAskOthers = (environments: EnvironmentInfo[]): boolean =>
  otherAgents(environments).some((ref) => !whyUnavailable(environments, ref));

/** The name of an agent's machine, unless it is the one of the server. */
export function otherMachine(
  environments: EnvironmentInfo[],
  { environmentId }: AgentRef,
): string | undefined {
  if (environmentId === "local") return undefined;
  const environment = environments.find(({ id }) => id === environmentId);
  return environment?.name ?? "another machine";
}

/** "Codex, Claude Code, and Antigravity" */
export const joinNames = (names: string[]): string =>
  new Intl.ListFormat("en").format(names);

/** Why an agent cannot be asked right now, if there is a reason. */
export function whyUnavailable(
  environments: EnvironmentInfo[],
  ref: AgentRef,
): string | undefined {
  if (environments.length === 0) return undefined; // The list is not here yet.
  const environment = environments.find(({ id }) => id === ref.environmentId);
  if (!environment) return "Its machine is not connected to Porta any more.";
  if (!environment.connected) return `${environment.name} is not connected.`;
  const agent = findAgent(environments, ref)?.agent;
  if (!agent) {
    // It names those that are on as well, because it switches off all others.
    const names = environment.agents.map(({ adapterId }) => adapterId);
    return `This agent is off on ${environment.name}. To use it, set PORTA_AGENTS=${[...names, ref.adapterId].join(",")} in the .env file of Porta there, and restart it.`;
  }
  if (agent.state === "ready") return undefined;
  return agent.detail ?? `${agent.name} is not available.`;
}

/** The agent's name, with its machine unless it runs next to the server. */
export function agentLabel(
  environments: EnvironmentInfo[],
  ref: AgentRef,
): string {
  const found = findAgent(environments, ref);
  if (!found) return ref.adapterId;
  const { environment, agent } = found;
  return environment.kind === "local"
    ? agent.name
    : `${agent.name} on ${environment.name}`;
}
