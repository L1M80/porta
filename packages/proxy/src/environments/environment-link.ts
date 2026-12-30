import {
  AdapterError,
  toRunError,
  type AdapterRun,
  type RunListener,
  type RunTools,
} from "../adapters/types.js";
import type { RunError } from "../contract/index.js";
import type { LinkConnection } from "./link-connection.js";
import {
  CLOSE_REPLACED,
  CLOSE_STOPPED,
  linkCalls,
  type CallParams,
  type CallResult,
  type Hello,
  type HostMessage,
  type LinkMethod,
  type OfferedAgent,
  type RunOrder,
  type ServerMessage,
} from "./link-protocol.js";
import { ParseError } from "../parse.js";
import { RemoteAdapter } from "./remote-adapter.js";
import { RemoteRun } from "./remote-run.js";

export interface LinkTiming {
  /** How long an unfinished run waits for its machine to come back. */
  graceMs: number;
  /** How long a machine may take to answer a call. */
  callMs: number;
}

type ToolMessage = Extract<HostMessage, { type: "tool" }>;

interface PendingCall {
  resolve(value: unknown): void;
  reject(err: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** The server's side of one machine. It outlives the single connections. */
export class EnvironmentLink {
  /** The machine's name, for messages to a person. */
  readonly name: string;
  private readonly timing: LinkTiming;
  private readonly agents = new Map<string, RemoteAdapter>();
  private readonly runs = new Set<RemoteRun>();
  private readonly calls = new Map<number, PendingCall>();
  private lastCallId = 0;
  private connection: LinkConnection | undefined;
  /** The machine has been here since Porta started. */
  private wasConnected = false;
  private connectedInstance: string | undefined;
  private graceTimer: ReturnType<typeof setTimeout> | undefined;
  private graceEndsAt = 0;

  constructor(name: string, agents: OfferedAgent[], timing: LinkTiming) {
    this.name = name;
    this.timing = timing;
    this.offer(agents);
    this.expectMachine(Date.now());
  }

  get connected(): boolean {
    return this.connection !== undefined;
  }

  /** The program at the other end. Another value means that it was restarted. */
  get instanceId(): string | undefined {
    return this.connectedInstance;
  }

  adapters(): RemoteAdapter[] {
    return [...this.agents.values()];
  }

  adapter(adapterId: string): RemoteAdapter | undefined {
    return this.agents.get(adapterId);
  }

  /** Takes over from an earlier connection and picks up every open run. */
  attach(connection: LinkConnection, hello: Hello): void {
    const { connection: earlier } = this;
    if (earlier) {
      this.detach(earlier);
      void earlier.close(CLOSE_REPLACED);
    }
    clearTimeout(this.graceTimer);
    // The timer stands still while this machine sleeps, so a run can still be
    // open long after its grace period.
    const isLate = Date.now() > this.graceEndsAt;
    this.connection = connection;
    this.wasConnected = true;
    this.connectedInstance = hello.instanceId;
    this.offer(hello.agents);
    for (const run of [...this.runs]) run.deliver(isLate);
  }

  /**
   * The connection is gone. Open runs wait for the next one, but not forever.
   * Returns false when the link did not use this one.
   */
  detach(connection: LinkConnection): boolean {
    if (connection !== this.connection) return false;
    this.disconnect();
    this.expectMachine(connection.expiresAt);
    return true;
  }

  /** What waits for the machine is given up when it does not come in time. */
  private expectMachine(goneSince: number): void {
    const { graceMs } = this.timing;
    this.graceEndsAt = goneSince + graceMs;
    this.graceTimer = setTimeout(() => {
      const error: RunError = {
        code: "connection_lost",
        message: `The connection to ${this.name} was lost while the agent was working. It may still be working there.`,
      };
      for (const run of [...this.runs]) if (!run.stopped) run.interrupt(error);
    }, graceMs);
  }

  /** Gives the machine up. It may go on with what it is doing. */
  async close(reason: RunError): Promise<void> {
    clearTimeout(this.graceTimer);
    const { connection } = this;
    this.disconnect();
    this.endRuns(reason);
    await connection?.close(CLOSE_STOPPED);
  }

  receive(message: HostMessage): void {
    if (message.type === "event") {
      for (const run of this.runs) {
        if (run.id === message.runId) run.receive(message.event);
      }
      return;
    }
    if (message.type === "tool") {
      void this.useTool(message);
      return;
    }
    const call = this.calls.get(message.id);
    if (!call) return; // The answer came too late.
    this.calls.delete(message.id);
    clearTimeout(call.timer);
    if (message.type === "result") call.resolve(message.value);
    else
      call.reject(new AdapterError(message.error.code, message.error.message));
  }

  /** Returns false when the message is too large. */
  send(message: ServerMessage): boolean {
    return this.connection?.send(message) ?? true;
  }

  /** Hands a run to its agent and follows it until it ends. */
  open(order: RunOrder, listener: RunListener, tools?: RunTools): AdapterRun {
    const run = new RemoteRun(
      this,
      order,
      listener,
      () => this.runs.delete(run),
      tools,
    );
    this.runs.add(run);
    // Porta asks for its runs as soon as it starts, and no machine connects as
    // fast as that.
    const isOnItsWay = !this.wasConnected && Date.now() < this.graceEndsAt;
    if (this.connected) run.deliver();
    else if (order.type === "start" || !isOnItsWay) run.refuse(this.offline());
    return run;
  }

  /** Ends the open runs of one agent, or of all of them. */
  endRuns(error: RunError, agent?: string): void {
    // A copy, because whoever hears about it may start the next run at once.
    for (const run of [...this.runs]) {
      if (!agent || run.agent === agent) run.interrupt(error);
    }
  }

  call<M extends LinkMethod>(
    agent: string,
    method: M,
    params: CallParams<M>,
  ): Promise<CallResult<M>> {
    if (!this.connected) return Promise.reject(this.offline());
    const id = ++this.lastCallId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        reject(
          new AdapterError(
            "connection_lost",
            `${this.name} did not answer in time. Try again.`,
          ),
        );
      }, this.timing.callMs);
      this.calls.set(id, { resolve, reject, timer });
      if (!this.send({ type: "call", id, agent, method, params })) {
        this.calls.delete(id);
        clearTimeout(timer);
        reject(this.tooLarge());
      }
    }).then((value) => this.readResult(method, value));
  }

  offline(): AdapterError {
    return new AdapterError(
      "environment_offline",
      `${this.name} is offline. Start Porta there or check its network, then try again.`,
    );
  }

  tooLarge(): AdapterError {
    return new AdapterError(
      "agent_error",
      `This request is too large to send to ${this.name}.`,
    );
  }

  /**
   * Uses a tool for an agent of this machine. The machine only says which run it
   * is for. Whether that one is still open and has the tool is decided here.
   */
  private async useTool(message: ToolMessage): Promise<void> {
    const { id, runId, name, input } = message;
    // On another connection, nobody waits for the answer.
    const connection = this.connection!;
    const answer = (text: string, isError?: boolean) =>
      connection.send({ type: "tool_result", id, text, isError });
    try {
      const tools = [...this.runs].find((run) => run.id === runId)?.tools;
      if (!tools?.definitions.some((tool) => tool.name === name))
        throw new Error("This turn cannot use this tool.");
      if (answer(await tools.call(name, input))) return;
      throw new Error("The answer of this tool is too large to send.");
    } catch (err) {
      answer(toRunError(err).message, true);
    }
  }

  private readResult<M extends LinkMethod>(
    method: M,
    value: unknown,
  ): CallResult<M> {
    try {
      return linkCalls[method].result(value, method) as CallResult<M>;
    } catch (err) {
      if (!(err instanceof ParseError)) throw err;
      console.warn(
        `[environments] ${this.name} sent invalid data. ${err.message}.`,
      );
      throw new AdapterError(
        "agent_error",
        `${this.name} sent an answer that Porta cannot read. Update Porta on both machines.`,
      );
    }
  }

  private offer(agents: OfferedAgent[]): void {
    const offered = new Set(agents.map((agent) => agent.adapterId));
    for (const [id, adapter] of this.agents) {
      if (offered.has(id)) continue;
      this.agents.delete(id);
      this.endRuns(
        {
          code: "agent_unavailable",
          message: `${this.name} does not offer ${adapter.name} any more.`,
        },
        id,
      );
    }
    for (const agent of agents) {
      const known = this.agents.get(agent.adapterId);
      if (known) known.update(agent);
      else this.agents.set(agent.adapterId, new RemoteAdapter(this, agent));
    }
  }

  private disconnect(): void {
    this.connection = undefined;
    this.connectedInstance = undefined;
    this.rejectCalls();
  }

  /** Whether the machine still acted on them is unknown. */
  private rejectCalls(): void {
    for (const call of this.calls.values()) {
      clearTimeout(call.timer);
      call.reject(
        new AdapterError(
          "connection_lost",
          `The connection to ${this.name} was lost before it answered. Try again when it is back.`,
        ),
      );
    }
    this.calls.clear();
  }
}
