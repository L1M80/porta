/** Where agents run, what they can do, and the sessions they already have. */

/**
 * What an agent may do without asking.
 *
 * - `ask`: read files freely, ask before running commands or changing files.
 * - `edit`: also change files in the project without asking.
 *
 * Porta has no "allow everything" level.
 */
export type AccessLevel = "ask" | "edit";

export interface AgentCapabilities {
  /** Can start a new session in a chosen project. */
  newSessions: boolean;
  /** Can continue in a copy when the original is in use elsewhere. */
  copySessions: boolean;
  /** Search covers message text, not only titles and project names. */
  searchContent: boolean;
  /**
   * Keeps to the access level that Porta gives it. Otherwise, only its own
   * settings decide what it asks for.
   */
  accessLevels: boolean;
}

export interface AgentInfo {
  adapterId: string;
  name: string;
  /** Default mention handle, without "@". */
  handle: string;
  state: "ready" | "unavailable";
  /** Why it is unavailable, written for the person who has to fix it. */
  detail?: string;
  version?: string;
  capabilities: AgentCapabilities;
}

export interface EnvironmentInfo {
  /** "local" for the machine that runs the server. */
  id: string;
  name: string;
  kind: "local" | "remote";
  connected: boolean;
  agents: AgentInfo[];
  /** Porta knows them, but offers them only once PORTA_AGENTS names them. */
  agentsOff?: Pick<AgentInfo, "adapterId" | "name">[];
}

/** Which agent on which machine. */
export interface AgentRef {
  environmentId: string;
  adapterId: string;
}

/**
 * Identifies one native session. The native ID alone is not enough: two
 * machines can hold sessions with the same ID.
 */
export interface SessionRef extends AgentRef {
  nativeSessionId: string;
}

export interface ProjectRef {
  /** Groups sessions across machines, so it is a name and not a path. */
  name: string;
  /** Absolute path on the machine that owns it. */
  path?: string;
}

export interface NativeSession extends SessionRef {
  title: string;
  project?: ProjectRef;
  createdAt?: string;
  updatedAt: string;
  activity: "idle" | "running" | "unknown";
  /** Another client on that machine has the session open. */
  openElsewhere?: boolean;
  /** The Porta thread that continues this session, if there is one. */
  threadId?: string;
  /** Text around a search match. */
  snippet?: string;
}
