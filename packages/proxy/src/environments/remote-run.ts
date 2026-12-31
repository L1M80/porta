import { keyOfUpdate } from "../adapters/live-input.js";
import { RunEmitter } from "../adapters/run-emitter.js";
import type {
  AdapterRun,
  RunEvent,
  RunListener,
  RunResult,
  RunTools,
  SteerRequest,
} from "../adapters/types.js";
import type { ApprovalResponse, RunError } from "../contract/index.js";
import type { EnvironmentLink } from "./environment-link.js";
import { parseRunEvent, type RunOrder } from "./link-protocol.js";
import { ParseError } from "../parse.js";
import { RunState } from "./run-state.js";

/** One run as the server sees it. It stays open while its machine is away. */
export class RemoteRun implements AdapterRun {
  private readonly link: EnvironmentLink;
  private readonly emitter: RunEmitter;
  private readonly onEnd: () => void;
  private readonly state = new RunState();
  private order: RunOrder;
  private runTools: RunTools | undefined;
  /** The program that got the order. */
  private instanceId: string | undefined;
  private lostTrack = false;
  private isStopped = false;
  private nativeSessionId: string | undefined;
  private nativeTurnId: string | undefined;
  private readonly steerKeys: string[] = [];

  constructor(
    link: EnvironmentLink,
    order: RunOrder,
    listener: RunListener,
    onEnd: () => void,
    tools?: RunTools,
  ) {
    this.link = link;
    this.order = order;
    this.runTools = tools;
    this.emitter = new RunEmitter(listener);
    this.onEnd = onEnd;
    if (order.type === "recover") {
      this.nativeTurnId = order.request.nativeTurnId;
      this.steerKeys.push(...(order.request.steerKeys ?? []));
    }
    this.nativeSessionId = order.request.nativeSessionId;
  }

  get id(): string {
    return this.order.request.runId;
  }

  get agent(): string {
    return this.order.agent;
  }

  /** The human stopped the run. Its machine will hear of it, however late. */
  get stopped(): boolean {
    return this.isStopped;
  }

  /** What the agent may still use. Nothing brings it back once it is gone. */
  get tools(): RunTools | undefined {
    return this.runTools;
  }

  get lookupOnly(): boolean {
    return this.order.type === "recover";
  }

  async steer(request: SteerRequest): Promise<boolean> {
    if (
      this.isStopped ||
      this.lostTrack ||
      !this.link.connected ||
      this.emitter.finished ||
      request.nativeTurnId !== this.nativeTurnId
    )
      return false;
    // If the other program restarts, recover with the same inputs even if
    // the link broke before its acknowledgement.
    this.steerKeys.push(keyOfUpdate(request));
    const received = await this.link.call(this.agent, "steer", {
      runId: this.id,
      ...request,
    });
    if (!received) this.steerKeys.pop();
    return received;
  }

  async cancel(): Promise<void> {
    if (this.emitter.finished) return;
    this.isStopped = true;
    // It is never handed over again, so nobody has to keep the prompt.
    this.onlyLookUp();
    try {
      await this.link.call(this.agent, "cancelRun", { runId: this.id });
    } catch (err) {
      // Without a connection, `deliver` tells the machine when it is back.
      if (this.link.connected) throw err;
    }
  }

  async respond(approvalId: string, response: ApprovalResponse): Promise<void> {
    if (this.emitter.finished)
      throw new Error("This request is no longer open.");
    try {
      await this.link.call(this.agent, "respond", {
        runId: this.id,
        approvalId,
        response,
      });
    } catch (err) {
      // When the machine is back, it tells whether the request is still open.
      this.state.forgetRequest(approvalId);
      throw err;
    }
  }

  /**
   * Hands the run to the machine, or asks it again where the run stands. A
   * program that knows the run repeats its state. If it does not know it, the
   * order was lost on the way and may still start the run. Long after that, or
   * when the program is a new one, the agent may have done the work already. The
   * order then asks for the run without starting anything. So it does for a run
   * that the human has stopped.
   */
  deliver(isLate = false): void {
    const { instanceId } = this.link;
    const isNewProgram =
      this.instanceId !== undefined && this.instanceId !== instanceId;
    if (isLate || isNewProgram || this.isStopped) {
      this.lostTrack = true;
      this.onlyLookUp();
    }
    this.instanceId = instanceId;
    if (!this.link.send(this.order)) this.refuse(this.link.tooLarge());
    else if (this.isStopped) this.cancel().catch(() => {});
  }

  /** From here on, asks for the run without starting anything. */
  private onlyLookUp(): void {
    this.runTools = undefined;
    this.order = {
      type: "recover",
      agent: this.agent,
      request: {
        runId: this.id,
        nativeSessionId: this.nativeSessionId,
        nativeTurnId: this.nativeTurnId,
        promptId: this.order.request.promptId,
        ...(this.steerKeys.length ? { steerKeys: this.steerKeys } : {}),
      },
    };
  }

  receive(value: unknown): void {
    let event: RunEvent;
    try {
      event = parseRunEvent(value);
    } catch (err) {
      if (!(err instanceof ParseError)) throw err;
      this.skip(value, err);
      return;
    }
    if (event.type === "finished") {
      this.finish(this.explain(event.result));
      return;
    }
    // After a reconnect the machine repeats all it knows about the run.
    if (!this.state.apply(event)) return;
    if (this.state.isTooLarge) {
      this.giveUp();
      return;
    }
    if (event.type === "session") this.nativeSessionId = event.nativeSessionId;
    if (event.type === "accepted") this.nativeTurnId = event.nativeTurnId;
    this.emitter.emit(event);
  }

  /** Ends the run without its machine, which may still be working on it. */
  interrupt(error: RunError): void {
    this.end({ status: "interrupted", text: this.emitter.draft, error });
  }

  /** Ends a run that never got to its machine. */
  refuse({ code, message }: RunError): void {
    const status = this.order.type === "start" ? "failed" : "interrupted";
    // Not at once: the caller of `startRun` does not have the run yet.
    queueMicrotask(() =>
      this.end({ status, text: "", error: { code, message } }),
    );
  }

  /** A program that has gone wrong can report without end. */
  private giveUp(): void {
    this.cancel().catch(() => {});
    this.end({
      status: "interrupted",
      text: "",
      error: {
        code: "agent_error",
        message: `${this.link.name} sent more about this turn than Porta can keep. Check what the agent did there before you try again.`,
      },
    });
  }

  private finish(result: RunResult): void {
    this.end(result);
    this.link.send({ type: "confirm", runId: this.id });
  }

  private end(result: RunResult): void {
    this.onEnd();
    this.emitter.finish(result);
  }

  /** Neither the machine nor the agent's session can tell why a run is unfinished. */
  private explain(result: RunResult): RunResult {
    if (!this.lostTrack || result.status !== "interrupted" || result.error)
      return result;
    const text = result.text || this.emitter.draft;
    if (this.isStopped) return { ...result, status: "canceled", text };
    const where = `Porta lost track of this turn on ${this.link.name}`;
    return {
      ...result,
      text,
      error: this.nativeSessionId
        ? {
            code: "unfinished",
            message: `${where}. Check what the agent did there before you try again.`,
          }
        : {
            code: "server_stopped",
            message: `${where} while the agent was starting. The agent may have received the message.`,
          },
    };
  }

  /** One unreadable event costs a detail. An unreadable result ends the run. */
  private skip(value: unknown, err: ParseError): void {
    console.warn(
      `[environments] ${this.link.name} sent invalid data. ${err.message}.`,
    );
    if ((value as { type?: unknown } | null)?.type !== "finished") return;
    this.finish({
      status: "interrupted",
      text: this.emitter.draft,
      error: {
        code: "agent_error",
        message: `${this.link.name} sent a result that Porta cannot read. Update Porta on both machines.`,
      },
    });
  }
}
