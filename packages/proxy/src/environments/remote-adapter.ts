import type {
  AdapterRun,
  AdapterStatus,
  AgentAdapter,
  ReadSessionOptions,
  RecoverRequest,
  RunListener,
  RunRequest,
  RunTools,
  SessionHistory,
  SessionPage,
  SessionQuery,
} from "../adapters/types.js";
import type { AgentCapabilities, AgentModels } from "../contract/index.js";
import type { EnvironmentLink } from "./environment-link.js";
import type { OfferedAgent } from "./link-protocol.js";

/** An agent on another machine. */
export class RemoteAdapter implements AgentAdapter {
  readonly id: string;
  private readonly link: EnvironmentLink;
  private agent: OfferedAgent;

  constructor(link: EnvironmentLink, agent: OfferedAgent) {
    this.link = link;
    this.id = agent.adapterId;
    this.agent = agent;
  }

  get name(): string {
    return this.agent.name;
  }

  get handle(): string {
    return this.agent.handle;
  }

  get capabilities(): AgentCapabilities {
    return this.agent.capabilities;
  }

  /** The machine may offer the same agent differently after an update. */
  update(agent: OfferedAgent): void {
    this.agent = agent;
  }

  status(): Promise<AdapterStatus> {
    return this.link.call(this.id, "status", {});
  }

  models(): Promise<AgentModels> {
    // An unknown call would make an older host close the connection.
    if (this.agent.legacy) return Promise.resolve({ models: [] });
    return this.link.call(this.id, "models", {});
  }

  listSessions(query: SessionQuery): Promise<SessionPage> {
    return this.link.call(this.id, "listSessions", query);
  }

  readSession(
    nativeSessionId: string,
    options: ReadSessionOptions,
  ): Promise<SessionHistory | null> {
    return this.link.call(this.id, "readSession", {
      ...options,
      nativeSessionId,
    });
  }

  startRun(
    request: RunRequest,
    listener: RunListener,
    tools?: RunTools,
  ): AdapterRun {
    return this.link.open(
      { type: "start", agent: this.id, request, tools: tools?.definitions },
      listener,
      tools,
    );
  }

  recoverRun(request: RecoverRequest, listener: RunListener): AdapterRun {
    return this.link.open(
      { type: "recover", agent: this.id, request },
      listener,
    );
  }

  /** Leaves the agent alone: it belongs to the other machine. */
  async close(): Promise<void> {
    this.link.endRuns(
      {
        code: "server_stopped",
        message: `Porta stopped. The agent may still be working on ${this.link.name}.`,
      },
      this.id,
    );
  }
}
