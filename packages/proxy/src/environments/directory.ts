import {
  toRunError,
  type AdapterStatus,
  type AgentAdapter,
} from "../adapters/types.js";
import type {
  AgentInfo,
  AgentRef,
  EnvironmentInfo,
} from "../contract/index.js";
import type { EnvironmentStore } from "./environment-store.js";
import type { LinkServer } from "./link-server.js";
import { LOCAL_ENVIRONMENT_ID, type AgentDirectory } from "./types.js";

interface EnvironmentDirectoryOptions {
  /** What to call the machine that runs the server. */
  name: string;
  /** The agents on this machine. The directory closes them. */
  adapters: AgentAdapter[];
  agentsOff?: EnvironmentInfo["agentsOff"];
  store: EnvironmentStore;
  links: LinkServer;
  /** How long an agent may take to report its status. */
  statusMs?: number;
}

export class EnvironmentDirectory implements AgentDirectory {
  private readonly name: string;
  private readonly adapters: AgentAdapter[];
  private readonly agentsOff: EnvironmentInfo["agentsOff"];
  private readonly store: EnvironmentStore;
  private readonly links: LinkServer;
  private readonly statusMs: number;

  constructor(options: EnvironmentDirectoryOptions) {
    this.name = options.name;
    this.adapters = options.adapters;
    this.agentsOff = options.agentsOff;
    this.store = options.store;
    this.links = options.links;
    this.statusMs = options.statusMs ?? 2_500;
  }

  get problem(): string | undefined {
    return this.store.problem;
  }

  async list(): Promise<EnvironmentInfo[]> {
    const local = this.describeAll(this.adapters).then(
      (agents): EnvironmentInfo => ({
        id: LOCAL_ENVIRONMENT_ID,
        name: this.name,
        kind: "local",
        connected: true,
        agents,
        agentsOff: this.agentsOff,
      }),
    );
    const remote = this.store
      .list()
      .map(async (known): Promise<EnvironmentInfo> => {
        const link = this.links.link(known.id)!;
        return {
          ...known,
          kind: "remote",
          connected: link.connected,
          agents: await this.describeAll(link.adapters()),
          agentsOff: link.agentsOff,
        };
      });
    return Promise.all([local, ...remote]);
  }

  find({ environmentId, adapterId }: AgentRef): AgentAdapter | undefined {
    return environmentId === LOCAL_ENVIRONMENT_ID
      ? this.adapters.find((adapter) => adapter.id === adapterId)
      : this.links.link(environmentId)?.adapter(adapterId);
  }

  environmentName(environmentId: string): string | undefined {
    return environmentId === LOCAL_ENVIRONMENT_ID
      ? this.name
      : this.store.get(environmentId)?.name;
  }

  onConnected(listener: (environmentId: string) => void): () => void {
    return this.links.onConnected(listener);
  }

  async close(): Promise<void> {
    await Promise.all([
      this.links.close(),
      ...this.adapters.map((adapter) => adapter.close()),
    ]);
  }

  private describeAll(adapters: AgentAdapter[]): Promise<AgentInfo[]> {
    return Promise.all(adapters.map((adapter) => this.describe(adapter)));
  }

  private async describe(adapter: AgentAdapter): Promise<AgentInfo> {
    return {
      adapterId: adapter.id,
      name: adapter.name,
      handle: adapter.handle,
      capabilities: adapter.capabilities,
      ...(await this.statusOf(adapter)),
    };
  }

  private async statusOf(adapter: AgentAdapter): Promise<AdapterStatus> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooSlow = new Promise<AdapterStatus>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            state: "unavailable",
            detail: `${adapter.name} did not answer in time.`,
          }),
        this.statusMs,
      );
    });
    try {
      return await Promise.race([adapter.status(), tooSlow]);
    } catch (err) {
      return { state: "unavailable", detail: toRunError(err).message };
    } finally {
      clearTimeout(timer);
    }
  }
}
