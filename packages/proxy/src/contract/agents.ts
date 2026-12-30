/** Where agents run, what they can do, and the sessions they already have. */

/**
 * What an agent may do without asking. No agent has to know all of these.
 *
 * - `ask`: read files freely, ask before running commands or changing files.
 * - `edit`: also change files in the project without asking.
 * - `plan`: read files, and show a plan before anything is changed.
 * - `auto`: the agent itself decides what it has to ask for.
 * - `full`: everything.
 */
export type AccessLevel = "ask" | "edit" | "plan" | "auto" | "full";

/** An access level, in the words that the agent's own clients use for it. */
export interface AccessOption {
  level: AccessLevel;
  name: string;
  description: string;
}

/** A native effort level. Some agents expose each level as a model variant. */
export interface EffortOption {
  level: string;
  name?: string;
  /** Also matches participants saved before variants were grouped. */
  model?: string;
}

/** A model, in the words that the agent's own clients use for it. */
export interface AgentModel {
  id: string;
  name: string;
  description?: string;
  efforts?: EffortOption[];
}

/** The models of an agent, in the order of its own list. */
export interface AgentModels {
  models: AgentModel[];
  /** ID of the one that it uses when nobody chooses, if Porta knows it. */
  usual?: string;
}

export interface AgentCapabilities {
  /** Can start a new session in a chosen project. */
  newSessions: boolean;
  /** Search covers message text, not only titles and project names. */
  searchContent: boolean;
  /**
   * The levels it offers, its usual one first. Empty when only its own settings
   * decide what it asks for.
   */
  accessLevels: AccessOption[];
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
  /** The Porta thread that continues this session, if there is one. */
  threadId?: string;
  /** Text around a search match. */
  snippet?: string;
}
