import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { vi } from "vitest";
import type { Attachment } from "../../../contract/index.js";
import type { LSInstance } from "../../../discovery.js";
import { uriFromPath } from "../../../file-paths.js";
import { messageTracker } from "../../../message-tracker.js";
import {
  conversationAffinity,
  conversationInstanceAffinity,
  discovery,
  rpc,
} from "../../../routing.js";
import type { AdapterContractHarness } from "../../../testing/adapter-contract.js";
import type { AgentBehavior } from "../../../testing/behavior.js";
import {
  FakeLanguageServer,
  type FakeConversation,
  type FakeLanguageServerOptions,
  type FakeWork,
} from "../../../testing/fake-language-server.js";
import {
  AntigravityAdapter,
  type AntigravityAdapterOptions,
} from "../adapter.js";

const TIMING = {
  activeMs: 5,
  heartbeatMs: 20,
  minActiveMs: 200,
  // Tests that wait for this shorten it. A slow machine would miss it otherwise.
  lostMs: 60_000,
  cancelMs: 3_000,
  cancelAgainMs: 50,
  matchMs: 100,
  statusMs: 0,
};

/** Porta next to Language Servers that only these tests know. */
export class AntigravityHarness implements AdapterContractHarness {
  readonly cwd = "/work/my project #1";
  adapter: AntigravityAdapter;
  /** What runs on this machine. Tests may add more. */
  readonly servers: FakeLanguageServer[];
  private readonly home = mkdtempSync(join(tmpdir(), "porta-antigravity-"));
  /** Requests to a Language Server that have no answer yet. */
  private readonly underWay = new Set<Promise<unknown>>();

  private constructor(
    readonly server: FakeLanguageServer,
    private readonly timing: AntigravityAdapterOptions["timing"],
  ) {
    this.servers = [server];
    vi.stubEnv("HOME", this.home);
    vi.stubEnv("USERPROFILE", this.home);
    this.adapter = this.createAdapter();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(
      discovery as unknown as { discover(): Promise<LSInstance[]> },
      "discover",
    ).mockImplementation(async () =>
      this.servers.flatMap(({ instance }) => instance ?? []),
    );
    const call = rpc.call.bind(rpc);
    vi.spyOn(rpc, "call").mockImplementation((...request) => {
      const answer = call<never>(...request);
      const end = () => this.underWay.delete(answer);
      this.underWay.add(answer);
      answer.then(end, end);
      return answer;
    });
    forgetAll();
  }

  static async create(
    options: {
      server?: FakeLanguageServerOptions;
      timing?: AntigravityAdapterOptions["timing"];
    } = {},
  ): Promise<AntigravityHarness> {
    const server = new FakeLanguageServer(options.server);
    await server.start();
    return new AntigravityHarness(server, options.timing);
  }

  next(work: AgentBehavior | FakeWork): void {
    this.server.next(work);
  }

  prompts(): string[] {
    return this.server.prompts;
  }

  images(): Attachment[] {
    return this.server.images;
  }

  async restart(): Promise<AntigravityAdapter> {
    await this.adapter.close();
    for (const id of this.server.conversations.keys()) {
      messageTracker.clearConversation(id);
    }
    forgetAll();
    this.adapter = this.createAdapter();
    return this.adapter;
  }

  async addServer(
    path: string,
    options: FakeLanguageServerOptions = {},
  ): Promise<FakeLanguageServer> {
    const server = new FakeLanguageServer({
      workspaceUris: [uriFromPath(path)],
      ...options,
    });
    await server.start();
    this.servers.push(server);
    discovery.invalidate();
    return server;
  }

  /** Adds a conversation that no Language Server has loaded yet. */
  putOnDisk(
    conversation: Partial<FakeConversation>,
    app = "antigravity",
  ): FakeConversation {
    const added = this.server.addConversation({
      ...conversation,
      isUnloaded: true,
    });
    const folder = join(this.home, ".gemini", app, "conversations");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `${added.id}.pb`);
    writeFileSync(file, "");
    utimesSync(file, new Date(), new Date(added.lastModifiedTime));
    return added;
  }

  async dispose(): Promise<void> {
    await this.adapter.close();
    await Promise.all(this.servers.map((server) => server.stop()));
    // Porta repeats a request that failed. It must not reach the next test.
    while (this.underWay.size > 0) {
      await Promise.allSettled(this.underWay);
      await nextTurn();
    }
    forgetAll();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(this.home, { recursive: true, force: true });
  }

  private createAdapter(): AntigravityAdapter {
    return new AntigravityAdapter({ timing: { ...TIMING, ...this.timing } });
  }
}

/** Porta keeps these for as long as it runs. */
function forgetAll(): void {
  discovery.invalidate();
  conversationAffinity.clear();
  conversationInstanceAffinity.clear();
}
