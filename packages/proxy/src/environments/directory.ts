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
import { LOCAL_ENVIRONMENT_ID, type AgentDirectory } from "./types.js";

interface EnvironmentDirectoryOptions {
  /** What to call the machine that runs the server. */
  name: string;
  /** The agents on this machine. The directory closes them. */
  adapters: AgentAdapter[];
  agentsOff?: EnvironmentInfo["agentsOff"];
  /** How long an agent may take to report its status. */
  statusMs?: number;
}

/** Knows only the machine that runs the server. */
export class EnvironmentDirectory implements AgentDirectory {
  private readonly name: string;
  private readonly adapters: AgentAdapter[];
  private readonly agentsOff: EnvironmentInfo["agentsOff"];
  private readonly statusMs: number;

  constructor(options: EnvironmentDirectoryOptions) {
    this.name = options.name;
    this.adapters = options.adapters;
    this.agentsOff = options.agentsOff;
    this.statusMs = options.statusMs ?? 2_500;
  }

  async list(): Promise<EnvironmentInfo[]> {
    const agents = await Promise.all(
      this.adapters.map((adapter) => this.describe(adapter)),
    );
    return [
      {
        id: LOCAL_ENVIRONMENT_ID,
        name: this.name,
        kind: "local",
        connected: true,
        agents,
        agentsOff: this.agentsOff,
      },
    ];
  }

  find({ environmentId, adapterId }: AgentRef): AgentAdapter | undefined {
    return environmentId === LOCAL_ENVIRONMENT_ID
      ? this.adapters.find((adapter) => adapter.id === adapterId)
      : undefined;
  }

  environmentName(environmentId: string): string | undefined {
    return environmentId === LOCAL_ENVIRONMENT_ID ? this.name : undefined;
  }

  /** This machine is always there. */
  onConnected(): () => void {
    return () => {};
  }

  async close(): Promise<void> {
    await Promise.all(this.adapters.map((adapter) => adapter.close()));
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
