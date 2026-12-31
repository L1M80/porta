import {
  AdapterError,
  toRunError,
  type AdapterRun,
  type AgentAdapter,
  type RunEvent,
  type RunResult,
  type RunTools,
} from "../adapters/types.js";
import type { LinkConnection } from "./link-connection.js";
import {
  linkCalls,
  type RunOrder,
  type ServerMessage,
} from "./link-protocol.js";
import { RunState } from "./run-state.js";

type CallMessage = Extract<ServerMessage, { type: "call" }>;

/** Far more than anybody has open at once. */
const MAX_RUNS = 1_000;
const TOO_MANY_RUNS: RunResult = {
  status: "failed",
  text: "",
  error: {
    code: "agent_unavailable",
    message:
      "Too many turns are still open on the agent's machine. Restart Porta there.",
  },
};

interface HostedRun {
  state: RunState;
  /** The connection that asked about the run last. It gets the next events. */
  follower: LinkConnection;
  handle?: AdapterRun;
  finishedAt?: number;
  /** The server only looks it up by now, and has no tools for it any more. */
  lookedUp?: boolean;
}

interface ToolCall {
  resolve(text: string): void;
  reject(err: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * The agents of this machine, as the Porta server uses them. Runs go on while
 * the server is away. It asks for each one again when it is back.
 */
export class HostedAgents {
  private readonly adapters: AgentAdapter[];
  /** How long a result waits for the server to confirm it. */
  private readonly keepResultMs: number;
  /** How long the server may take to answer when an agent uses a tool. */
  private readonly toolMs: number;
  private readonly runs = new Map<string, HostedRun>();
  private readonly toolCalls = new Map<number, ToolCall>();
  private lastToolCallId = 0;

  constructor(adapters: AgentAdapter[], keepResultMs: number, toolMs: number) {
    this.adapters = adapters;
    this.keepResultMs = keepResultMs;
    this.toolMs = toolMs;
  }

  receive(connection: LinkConnection, message: ServerMessage): void {
    switch (message.type) {
      case "call":
        void this.answer(connection, message);
        return;
      case "start":
      case "recover":
        this.follow(connection, message);
        return;
      case "tool_result":
        this.endToolCall(message.id, message.text, message.isError);
        return;
      case "confirm":
        if (this.runs.get(message.runId)?.finishedAt)
          this.runs.delete(message.runId);
        return;
    }
  }

  /** The runs go on, but nobody answers what their agents have asked for. */
  disconnected(): void {
    const reason = "The connection to Porta was lost. Tool result unknown.";
    for (const id of this.toolCalls.keys()) this.endToolCall(id, reason, true);
  }

  private async answer(
    connection: LinkConnection,
    call: CallMessage,
  ): Promise<void> {
    const { id } = call;
    try {
      const value = await this.perform(call);
      if (connection.send({ type: "result", id, value })) return;
      throw new Error("The answer is too large to send to the Porta server.");
    } catch (err) {
      connection.send({ type: "error", id, error: toRunError(err) });
    }
  }

  private async perform({
    agent,
    method,
    params,
  }: CallMessage): Promise<unknown> {
    switch (method) {
      case "status":
        return this.adapter(agent).status();
      case "models":
        return this.adapter(agent).models();
      case "listSessions":
        return this.adapter(agent).listSessions(
          linkCalls.listSessions.params(params, method),
        );
      case "readSession": {
        const { nativeSessionId, ...options } = linkCalls.readSession.params(
          params,
          method,
        );
        return this.adapter(agent).readSession(nativeSessionId, options);
      }
      case "cancelRun": {
        const { runId } = linkCalls.cancelRun.params(params, method);
        return this.run(runId).handle?.cancel();
      }
      case "steer": {
        const { runId, ...input } = linkCalls.steer.params(params, method);
        const run = this.runs.get(runId);
        return run?.handle?.steer?.(input) ?? false;
      }
      case "respond": {
        const { runId, approvalId, response } = linkCalls.respond.params(
          params,
          method,
        );
        const run = this.run(runId);
        await run.handle?.respond(approvalId, response);
        // The result of this call can get lost. An event is repeated.
        record(runId, run, { type: "approval_closed", approvalId, response });
        return undefined;
      }
    }
  }

  /** Repeats what is known about a run and goes on from there. */
  private follow(connection: LinkConnection, order: RunOrder): void {
    const { runId } = order.request;
    const run = this.runs.get(runId);
    if (!run) {
      this.begin(connection, order);
      return;
    }
    run.follower = connection;
    if (order.type === "recover") run.lookedUp = true;
    for (const event of run.state.events()) report(connection, runId, event);
  }

  private begin(follower: LinkConnection, order: RunOrder): void {
    this.forgetOldRuns();
    const { runId } = order.request;
    if (this.runs.size >= MAX_RUNS) {
      report(follower, runId, { type: "finished", result: TOO_MANY_RUNS });
      return;
    }
    const run: HostedRun = { state: new RunState(), follower };
    // Kept from here on, so the same order never reaches the agent twice.
    this.runs.set(runId, run);
    const listener = (event: RunEvent) => record(runId, run, event);
    const end = (result: RunResult) => listener({ type: "finished", result });
    try {
      const adapter = this.adapter(order.agent);
      run.handle =
        order.type === "start"
          ? adapter.startRun(
              order.request,
              listener,
              order.tools && this.toolsOf(runId, run, order.tools),
            )
          : adapter.recoverRun(order.request, listener);
    } catch (err) {
      end({ status: "failed", text: "", error: toRunError(err) });
    }
  }

  /**
   * Passes tool calls on to the server, but only as this run and while it lasts.
   * Its ID is not enough for that: a run that found the agent busy is started
   * again with the same one.
   */
  private toolsOf(
    runId: string,
    run: HostedRun,
    definitions: RunTools["definitions"],
  ): RunTools {
    const call = (name: string, input: unknown) =>
      new Promise<string>((resolve, reject) => {
        if (run.finishedAt || run.lookedUp)
          throw new Error("This turn cannot use this tool any more.");
        if (!run.follower.isOpen) throw new Error("Porta is out of reach.");
        const id = ++this.lastToolCallId;
        const fail = (reason: string) => this.endToolCall(id, reason, true);
        const timer = setTimeout(
          () => fail("Porta timed out. Tool result unknown."),
          this.toolMs,
        );
        this.toolCalls.set(id, { resolve, reject, timer });
        if (!run.follower.send({ type: "tool", id, runId, name, input }))
          fail("This is too large to send to Porta.");
      });
    return { definitions, call };
  }

  /** Does nothing when the answer comes too late. */
  private endToolCall(id: number, text: string, isError?: boolean): void {
    const call = this.toolCalls.get(id);
    if (!call) return;
    this.toolCalls.delete(id);
    clearTimeout(call.timer);
    if (isError) call.reject(new Error(text));
    else call.resolve(text);
  }

  private adapter(adapterId: string): AgentAdapter {
    const adapter = this.adapters.find(({ id }) => id === adapterId);
    if (adapter) return adapter;
    throw new AdapterError(
      "agent_unavailable",
      "This machine does not offer this agent.",
    );
  }

  private run(runId: string): HostedRun {
    const run = this.runs.get(runId);
    if (run) return run;
    throw new Error("The machine does not know this run any more.");
  }

  private forgetOldRuns(): void {
    const oldest = Date.now() - this.keepResultMs;
    for (const [runId, { finishedAt }] of this.runs) {
      if (finishedAt !== undefined && finishedAt < oldest)
        this.runs.delete(runId);
    }
  }
}

/** Remembers an event for the server's next question, and passes it on. */
function record(runId: string, run: HostedRun, event: RunEvent): void {
  if (!run.state.apply(event)) return;
  if (event.type === "finished") run.finishedAt = Date.now();
  report(run.follower, runId, event);
}

function report(
  connection: LinkConnection,
  runId: string,
  event: RunEvent,
): void {
  if (connection.send({ type: "event", runId, event })) return;
  console.warn("[environments] Left out something that is too large to send.");
  if (event.type !== "finished") return;
  // Without a result the run would never end on the server.
  const error = {
    code: "agent_error",
    message: "The answer is too large to send to the Porta server.",
  } as const;
  const result = { status: "failed", text: "", error } as const;
  connection.send({
    type: "event",
    runId,
    event: { type: "finished", result },
  });
}
