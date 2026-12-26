import type { AgentAdapter } from "../adapters/types.js";
import type { AgentRef, EnvironmentInfo } from "../contract/index.js";

/**
 * Every agent Porta can reach. Callers name one by its machine and its kind, so
 * nothing else in the server needs to know where an agent runs.
 */
export interface AgentDirectory {
  /** This machine first. */
  list(): Promise<EnvironmentInfo[]>;
  /** Undefined when the machine or agent is unknown. */
  find(ref: AgentRef): AgentAdapter | undefined;
  /** Undefined when the machine is unknown. */
  environmentName(environmentId: string): string | undefined;
  /** Runs when a machine comes back. Returns an unsubscribe function. */
  onConnected(listener: (environmentId: string) => void): () => void;
  close(): Promise<void>;
}

export const LOCAL_ENVIRONMENT_ID = "local";
