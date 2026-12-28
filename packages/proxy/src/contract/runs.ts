/** How a turn of an agent went. */

export type RunErrorCode =
  /**
   * The session is in use by another client on that machine. Porta tries again
   * by itself, unless nobody has asked the agent.
   */
  | "session_busy"
  | "session_not_found"
  | "agent_unavailable"
  | "environment_offline"
  /** No answer came in, so nobody can tell what the agent did or still does. */
  | "connection_lost"
  /** Porta stopped before it could tell whether the agent got the message. */
  | "server_stopped"
  /** Porta lost track of the turn, and the agent's session shows no answer. */
  | "unfinished"
  /** The agent did not confirm a stop in time. It may still be working. */
  | "stop_unconfirmed"
  | "agent_error";

export interface RunError {
  code: RunErrorCode;
  /** Written for the person reading the thread. */
  message: string;
}

export interface TokenUsage {
  /**
   * Without what comes from the agent's cache. An agent reads its whole session
   * again for each step, and that costs it very little.
   */
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /**
   * True when part of it is an estimate or missing: the agent reports nothing,
   * or Porta lost track of the run for a while.
   */
  estimated?: boolean;
}
