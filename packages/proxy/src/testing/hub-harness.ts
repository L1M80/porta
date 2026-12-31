/** A hub over scripted agents, and the clients that follow its threads. */

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { RunEmitter } from "../adapters/run-emitter.js";
import {
  AdapterError,
  type AdapterRun,
  type AgentAdapter,
  type ReadSessionOptions,
  type RecoverRequest,
  type RunListener,
  type RunRequest,
  type SessionQuery,
} from "../adapters/types.js";
import type {
  AgentRef,
  EnvironmentInfo,
  Message,
  PostMessageRequest,
  Run,
  ThreadEvent,
  ThreadFrame,
  ThreadSnapshot,
} from "../contract/index.js";
import type { AgentDirectory } from "../environments/types.js";
import {
  ThreadHub,
  type HubTiming,
  type ThreadNews,
} from "../hub/thread-hub.js";
import type { ScriptedAdapter } from "./scripted-adapter.js";

const FAST: HubTiming = {
  draftMs: 5,
  cancelMs: 200,
  readMs: 1_000,
  importMs: 1_000,
  refreshMs: 0,
  retryMs: 20,
  usageMs: 60_000,
  busyMs: 10,
  bidMs: 3_000,
  volunteerBidMs: 3_000,
  floorMs: 2_000,
};

/** The agents of several machines, without a real connection. */
export class TestDirectory implements AgentDirectory {
  private readonly machines: Map<string, AgentAdapter[]>;
  private readonly listeners = new Set<(environmentId: string) => void>();

  constructor(machines: Record<string, AgentAdapter[]>) {
    this.machines = new Map(Object.entries(machines));
  }

  async list(): Promise<EnvironmentInfo[]> {
    return Promise.all(
      [...this.machines].map(async ([id, adapters]) => ({
        id,
        name: id,
        kind: id === "local" ? ("local" as const) : ("remote" as const),
        connected: true,
        agents: await Promise.all(
          adapters.map(async (adapter) => ({
            adapterId: adapter.id,
            name: adapter.name,
            handle: adapter.handle,
            capabilities: adapter.capabilities,
            ...(await adapter.status()),
          })),
        ),
      })),
    );
  }

  find(ref: AgentRef): AgentAdapter | undefined {
    return this.machines
      .get(ref.environmentId)
      ?.find((adapter) => adapter.id === ref.adapterId);
  }

  environmentName(environmentId: string): string | undefined {
    return this.machines.has(environmentId) ? environmentId : undefined;
  }

  onConnected(listener: (environmentId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  announce(environmentId: string): void {
    for (const listener of this.listeners) listener(environmentId);
  }

  async close(): Promise<void> {
    await Promise.all(
      [...this.machines.values()].flat().map((adapter) => adapter.close()),
    );
  }
}

/** A connection to an agent that a test can cut while the agent goes on. */
export class CuttableLink implements AgentAdapter {
  readonly id: string;
  readonly name: string;
  readonly handle: string;
  readonly capabilities;
  private readonly agent: ScriptedAdapter;
  private readonly runs = new Set<RunEmitter>();
  private connected = true;

  constructor(agent: ScriptedAdapter) {
    this.agent = agent;
    this.id = agent.id;
    this.name = agent.name;
    this.handle = agent.handle;
    this.capabilities = agent.capabilities;
  }

  cut(): void {
    this.connected = false;
    for (const emitter of this.runs) {
      emitter.finish({
        status: "interrupted",
        text: emitter.draft,
        error: { code: "connection_lost", message: "The connection was lost." },
      });
    }
    this.runs.clear();
  }

  restore(): void {
    this.connected = true;
  }

  async status() {
    return this.agent.status();
  }

  async models() {
    this.assertConnected();
    return this.agent.models();
  }

  async listSessions(query: SessionQuery) {
    this.assertConnected();
    return this.agent.listSessions(query);
  }

  async readSession(nativeSessionId: string, options: ReadSessionOptions) {
    this.assertConnected();
    return this.agent.readSession(nativeSessionId, options);
  }

  startRun(request: RunRequest, listener: RunListener): AdapterRun {
    return this.follow(listener, "failed", (forward) =>
      this.agent.startRun(request, forward),
    );
  }

  recoverRun(request: RecoverRequest, listener: RunListener): AdapterRun {
    return this.follow(listener, "interrupted", (forward) =>
      this.agent.recoverRun(request, forward),
    );
  }

  async close(): Promise<void> {
    await this.agent.close();
  }

  private follow(
    listener: RunListener,
    offline: "failed" | "interrupted",
    begin: (forward: RunListener) => AdapterRun,
  ): AdapterRun {
    const emitter = new RunEmitter(listener);
    if (!this.connected) {
      emitter.finish({
        status: offline,
        text: "",
        error: {
          code: "environment_offline",
          message: "The machine is offline.",
        },
      });
      return { cancel: async () => {}, respond: async () => {} };
    }
    this.runs.add(emitter);
    return begin((event) =>
      event.type === "finished"
        ? emitter.finish(event.result)
        : emitter.emit(event),
    );
  }

  private assertConnected(): void {
    if (!this.connected) {
      throw new AdapterError("environment_offline", "The machine is offline.");
    }
  }
}

/** What a browser keeps of a thread: one snapshot, then every frame. */
export class TestClient {
  readonly frames: ThreadFrame[] = [];
  readonly messages = new Map<string, Message>();
  readonly drafts = new Map<string, string>();
  seq = 0;
  private readonly hub: ThreadHub;
  private readonly threadId: string;
  private unsubscribe: (() => void) | undefined;

  constructor(hub: ThreadHub, threadId: string) {
    this.hub = hub;
    this.threadId = threadId;
  }

  connect(): this {
    if (this.seq === 0) {
      const snapshot = this.hub.snapshot(this.threadId, 100);
      for (const message of snapshot.messages)
        this.messages.set(message.id, message);
      this.seq = snapshot.seq;
    }
    this.unsubscribe = this.hub.subscribe(this.threadId, this.seq, (frame) =>
      this.receive(frame),
    );
    return this;
  }

  disconnect(): void {
    this.unsubscribe?.();
  }

  events<T extends ThreadEvent["type"]>(type: T) {
    return this.frames.flatMap((frame) =>
      frame.type === "event" && frame.event.type === type
        ? [frame.event as Extract<ThreadEvent, { type: T }>]
        : [],
    );
  }

  private receive(frame: ThreadFrame): void {
    this.frames.push(frame);
    if (frame.type === "draft") {
      const draft = this.drafts.get(frame.runId) ?? "";
      this.drafts.set(frame.runId, draft.slice(0, frame.offset) + frame.text);
    }
    if (frame.type !== "event") return;
    // A gap or a repeated number means a missing or duplicate change.
    expect(frame.event.seq).toBe(this.seq + 1);
    this.seq = frame.event.seq;
    if (frame.event.type === "message.saved") {
      this.messages.set(frame.event.message.id, frame.event.message);
    }
  }
}

/** One thread in a hub, with the shortcuts most tests need. */
export class ThreadUnderTest {
  readonly hub: ThreadHub;
  readonly id: string;

  constructor(hub: ThreadHub, id: string) {
    this.hub = hub;
    this.id = id;
  }

  get snapshot(): ThreadSnapshot {
    return this.hub.snapshot(this.id, 1_000);
  }

  get runs(): Run[] {
    return this.snapshot.runs;
  }

  /** "Name: text" for every message, in the shared order. */
  get transcript(): string[] {
    const { thread, messages } = this.snapshot;
    const names = new Map(
      thread.participants.map(({ id, name }) => [id, name]),
    );
    return messages.map(
      ({ authorId, text }) => `${names.get(authorId)}: ${text}`,
    );
  }

  participant(handle: string): string {
    const found = this.snapshot.thread.participants.find(
      (p) => p.handle === handle,
    );
    if (!found) throw new Error(`No participant @${handle}`);
    return found.id;
  }

  message(text: string): Message {
    const found = this.snapshot.messages.find((message) =>
      message.text.includes(text),
    );
    if (!found) throw new Error(`No message with "${text}"`);
    return found;
  }

  post(text: string, more: Partial<PostMessageRequest> = {}): Message {
    return this.hub.post(this.id, {
      text,
      clientMessageId: randomUUID(),
      ...more,
    });
  }

  /** Posts, and waits until every agent is done. */
  async ask(
    text: string,
    more: Partial<PostMessageRequest> = {},
  ): Promise<void> {
    this.post(text, more);
    await this.settled();
  }

  /** Waits until no run is unfinished. */
  async settled(): Promise<void> {
    await vi.waitFor(() => {
      const open = this.runs.filter(({ status }) =>
        ["queued", "running", "waiting"].includes(status),
      );
      expect(open).toEqual([]);
    }, WAIT);
  }

  async waitFor(check: () => void): Promise<void> {
    await vi.waitFor(check, WAIT);
  }
}

const WAIT = { timeout: 5_000, interval: 5 };

/** Starts hubs over one data folder, so that a test can restart Porta. */
export class HubLab {
  readonly folder = mkdtempSync(join(tmpdir(), "porta-hub-"));
  /** All that the hubs have reported. */
  readonly news: ThreadNews[] = [];
  private readonly hubs: ThreadHub[] = [];

  async start(
    machines: Record<string, AgentAdapter[]>,
    dataFolder = this.folder,
    timing: Partial<HubTiming> = {},
  ): Promise<{ hub: ThreadHub; directory: TestDirectory }> {
    const directory = new TestDirectory(machines);
    const hub = new ThreadHub({
      dataFolder,
      agents: directory,
      onNews: (news) => this.news.push(news),
      timing: { ...FAST, ...timing },
    });
    this.hubs.push(hub);
    await hub.start();
    return { hub, directory };
  }

  dispose(): void {
    for (const hub of this.hubs) hub.stop();
    rmSync(this.folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Opens a gate from outside, to hold an agent in the middle of a turn. */
export function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}
