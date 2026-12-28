/**
 * Connects Porta to Antigravity through its Language Servers, which Porta
 * finds but does not start.
 */

import type { AgentCapabilities, AgentModels } from "../../contract/index.js";
import { discovery } from "../../routing.js";
import {
  toRunError,
  type AdapterRun,
  type AdapterStatus,
  type AgentAdapter,
  type ReadSessionOptions,
  type RecoverRequest,
  type RunListener,
  type RunRequest,
  type SessionHistory,
  type SessionPage,
  type SessionQuery,
} from "../types.js";
import { listModels } from "./conversations.js";
import { NOT_RUNNING, explain } from "./errors.js";
import { AntigravityRun, type RunTiming, type Task } from "./run.js";
import { listSessions, readSession } from "./sessions.js";

const TIMING = {
  lostMs: 60_000,
  cancelMs: 10_000,
  cancelAgainMs: 1_000,
  matchMs: 2_000,
  /** Looking for an Antigravity that is not running takes a while each time. */
  statusMs: 5_000,
};

export interface AntigravityAdapterOptions {
  /** Tests shorten these. */
  timing?: Partial<RunTiming> & Partial<typeof TIMING>;
}

export class AntigravityAdapter implements AgentAdapter {
  readonly id = "antigravity";
  readonly name = "Antigravity";
  readonly handle = "antigravity";
  readonly capabilities: AgentCapabilities = {
    newSessions: true,
    searchContent: false,
    accessLevels: [],
  };

  private readonly timing: RunTiming & typeof TIMING;
  private readonly runs = new Set<AntigravityRun>();
  private checked: { at: number; status: Promise<AdapterStatus> } | undefined;

  constructor({ timing }: AntigravityAdapterOptions = {}) {
    this.timing = { ...TIMING, ...timing };
  }

  status(): Promise<AdapterStatus> {
    const now = performance.now();
    if (!this.checked || now - this.checked.at > this.timing.statusMs) {
      this.checked = { at: now, status: this.check() };
    }
    return this.checked.status;
  }

  models(): Promise<AgentModels> {
    return explained(listModels());
  }

  listSessions(query: SessionQuery): Promise<SessionPage> {
    return explained(listSessions(query));
  }

  readSession(
    nativeSessionId: string,
    options: ReadSessionOptions,
  ): Promise<SessionHistory | null> {
    return explained(readSession(nativeSessionId, options));
  }

  startRun(request: RunRequest, listener: RunListener): AdapterRun {
    return this.run({ send: request }, listener);
  }

  recoverRun(request: RecoverRequest, listener: RunListener): AdapterRun {
    return this.run({ lookUp: request }, listener);
  }

  async close(): Promise<void> {
    for (const run of this.runs) run.stop();
  }

  private run(task: Task, listener: RunListener): AdapterRun {
    const run = new AntigravityRun(
      task,
      (event) => {
        if (event.type === "finished") this.runs.delete(run);
        listener(event);
      },
      this.timing,
    );
    this.runs.add(run);
    return run;
  }

  private async check(): Promise<AdapterStatus> {
    try {
      const instances = await discovery.getInstances();
      return instances.length > 0
        ? { state: "ready" }
        : { state: "unavailable", detail: NOT_RUNNING };
    } catch (err) {
      return { state: "unavailable", detail: toRunError(err).message };
    }
  }
}

async function explained<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (err) {
    throw explain(err);
  }
}
