import type { AgentAdapter } from "../adapters/types.js";
import type { AgentRef, EnvironmentInfo } from "../contract/index.js";

/**
 * Every agent Porta can reach, on this machine and on connected ones.
 *
 * Callers use the same adapter interface for both, so nothing else in the
 * server needs to know where an agent runs.
 */
export interface AgentDirectory {
  /** Why machines are missing, when Porta cannot read the list of them. */
  readonly problem?: string;
  /** This machine first. */
  list(): Promise<EnvironmentInfo[]>;
  /**
   * Undefined when the machine or agent is unknown. An agent on a machine that
   * is offline is still returned. Its calls fail with `environment_offline`.
   */
  find(ref: AgentRef): AgentAdapter | undefined;
  /** Undefined when the environment is unknown or was removed. */
  environmentName(environmentId: string): string | undefined;
  /**
   * Runs for every remote machine that is connected now, and whenever one
   * connects later. Returns an unsubscribe function.
   */
  onConnected(listener: (environmentId: string) => void): () => void;
  close(): Promise<void>;
}

export const LOCAL_ENVIRONMENT_ID = "local";
