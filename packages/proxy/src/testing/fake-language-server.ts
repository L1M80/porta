/**
 * A Language Server of Antigravity for tests. It speaks the part of the real
 * protocol that Porta uses, over HTTP, and plays what an agent does as native
 * steps. Like the real one, it leaves out empty fields.
 */

import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import type { NativeStep } from "../adapters/antigravity/steps.js";
import type { Attachment } from "../contract/index.js";
import type { LSInstance } from "../discovery.js";
import { uriToWorkspaceId } from "../routing.js";
import type { AgentBehavior } from "./behavior.js";

type Json = Record<string, any>;

/** What the agent does with one message. Rejects when it is stopped. */
export type FakeWork = (agent: FakeAgent) => Promise<void>;

export interface FakeConversation {
  id: string;
  trajectoryId: string;
  title: string;
  workspaceUri?: string;
  status: string;
  steps: NativeStep[];
  createdTime: string;
  lastModifiedTime: string;
  /** Only on disk until somebody reads it, so no list has it. */
  isUnloaded?: boolean;
  /**
   * Position of a step that cannot be sent, for example because a command
   * printed something that is not text. It spoils every batch that includes it.
   */
  brokenStep?: number;
}

export interface FakeLanguageServerOptions {
  /** Projects that are open. Without one, it serves conversations of all. */
  workspaceUris?: string[];
  /** Serves conversations of all projects, whatever is open. */
  isHub?: boolean;
  /** The app that it belongs to: "antigravity" or "antigravity-ide". */
  appDataDir?: string;
  /** The status that Antigravity shows while it waits for the human. */
  waitingStatus?: string;
  /** How long the agent takes to start after a message has shown up. */
  startMs?: number;
  /** The ID of every model by its name. The last one is recommended. */
  models?: Record<string, string>;
}

const RUN = {
  idle: "CASCADE_RUN_STATUS_IDLE",
  running: "CASCADE_RUN_STATUS_RUNNING",
  error: "CASCADE_RUN_STATUS_ERROR",
};

export const STEP = {
  user: "CORTEX_STEP_TYPE_USER_INPUT",
  response: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
  command: "CORTEX_STEP_TYPE_RUN_COMMAND",
  question: "CORTEX_STEP_TYPE_ASK_QUESTION",
  error: "CORTEX_STEP_TYPE_ERROR_MESSAGE",
};

export const STATUS = {
  generating: "CORTEX_STEP_STATUS_GENERATING",
  running: "CORTEX_STEP_STATUS_RUNNING",
  waiting: "CORTEX_STEP_STATUS_WAITING",
  done: "CORTEX_STEP_STATUS_DONE",
  failed: "CORTEX_STEP_STATUS_ERROR",
  canceled: "CORTEX_STEP_STATUS_CANCELED",
};

/** One polling step or two of an adapter in a test. */
const MOMENT_MS = 15;

/** The real one sends no more than this at once, and names it in its errors. */
const MAX_RESPONSE_BYTES = 4_194_304;

/** Thrown by `intercept`, this becomes the answer of the Language Server. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Thrown by `intercept`, this ends the connection without an answer. */
export class Disconnect extends Error {}

/** The agent while it works on one message. */
export class FakeAgent {
  private readonly stopped = new AbortController();
  private answer: ((interaction: Json) => void) | undefined;

  constructor(
    readonly server: FakeLanguageServer,
    readonly conversation: FakeConversation,
    private readonly waitingStatus: string,
  ) {}

  get signal(): AbortSignal {
    return this.stopped.signal;
  }

  /** Adds a step. The returned function replaces fields of it. */
  add(step: NativeStep): (change: NativeStep) => void {
    const { conversation } = this;
    const index = conversation.steps.length;
    conversation.steps.push({
      ...step,
      metadata: {
        createdAt: new Date().toISOString(),
        sourceTrajectoryStepInfo: {
          trajectoryId: conversation.trajectoryId,
          stepIndex: index,
        },
        ...step.metadata,
      },
    });
    this.touch();
    return (change) => {
      Object.assign(conversation.steps[index], change);
      this.touch();
    };
  }

  /** Writes an answer in place, in two parts. */
  async say(text: string): Promise<void> {
    const update = this.add({
      type: STEP.response,
      status: STATUS.generating,
      plannerResponse: { modifiedResponse: text.slice(0, 5) },
    });
    await this.pause();
    update({ plannerResponse: { modifiedResponse: text } });
    await this.pause();
    update({ status: STATUS.done });
  }

  /** Announces a tool, as the agent does before every step that uses one. */
  call(name: string, args: Json = {}): NativeStep["metadata"] {
    const toolCall = { name, argumentsJson: JSON.stringify(args) };
    this.add({
      type: STEP.response,
      status: STATUS.done,
      plannerResponse: { toolCalls: [toolCall] },
    });
    return { toolCall };
  }

  /** Waits until the human has answered this step. */
  async ask(step: NativeStep): Promise<{
    interaction: Json;
    update: (change: NativeStep) => void;
  }> {
    const update = this.add({ ...step, status: STATUS.waiting });
    this.conversation.status = this.waitingStatus;
    const interaction = await new Promise<Json>((resolve, reject) => {
      this.answer = resolve;
      this.signal.addEventListener("abort", () => reject(this.signal.reason));
    });
    this.answer = undefined;
    this.conversation.status = RUN.running;
    return { interaction, update };
  }

  async pause(ms = MOMENT_MS): Promise<void> {
    await pause(ms, undefined, { signal: this.signal });
  }

  /** Waits until an adapter has looked at the steps as they are now. */
  async wasRead(): Promise<void> {
    const { requests } = this.server;
    const known = requests.length;
    const isRead = ({ method }: { method: string }) =>
      method === "GetCascadeTrajectorySteps";
    while (!requests.slice(known).some(isRead)) await this.pause();
  }

  /** Takes what the human answered, in Porta or in Antigravity itself. */
  receive(interaction: Json): void {
    const { steps, trajectoryId } = this.conversation;
    const isKnown =
      interaction.trajectoryId === trajectoryId &&
      steps[interaction.stepIndex]?.status === STATUS.waiting;
    if (!this.answer || !isKnown) {
      throw new Refusal(400, "invalid_argument", "no such interaction");
    }
    this.answer(interaction);
  }

  stop(): void {
    this.stopped.abort(new Error("stopped"));
  }

  private touch(): void {
    this.conversation.lastModifiedTime = new Date().toISOString();
  }
}

export class FakeLanguageServer {
  /** The texts of all messages, in the order they arrived. */
  readonly prompts: string[] = [];
  /** The pictures of all messages, in the order they arrived. */
  readonly images: Attachment[] = [];
  readonly requests: { method: string; body: Json }[] = [];
  /** Kept when the server stops, as if it were on disk. */
  readonly conversations = new Map<string, FakeConversation>();
  /** Answers a request in place of the server, or throws. */
  intercept:
    | ((
        method: string,
        body: Json,
      ) => Json | undefined | Promise<Json | undefined>)
    | undefined;

  /** The agent that took the last message, by conversation. */
  private readonly agents = new Map<string, FakeAgent>();
  private readonly atWork = new Set<FakeAgent>();
  private readonly queue: FakeWork[] = [];
  private readonly workspaceUris: string[];
  private readonly isHub: boolean;
  private readonly appDataDir: string;
  private readonly waitingStatus: string;
  private readonly startMs: number;
  private readonly models: Record<string, string>;
  private csrfToken = "";
  private server: Server | undefined;

  constructor(options: FakeLanguageServerOptions = {}) {
    this.workspaceUris = options.workspaceUris ?? [];
    this.isHub = options.isHub ?? false;
    this.appDataDir = options.appDataDir ?? "antigravity";
    this.waitingStatus = options.waitingStatus ?? RUN.idle;
    this.startMs = options.startMs ?? MOMENT_MS;
    this.models = options.models ?? {
      Small: "MODEL_SMALL",
      Large: "MODEL_LARGE",
    };
  }

  /** What Porta discovers. Undefined while it is not running. */
  get instance(): LSInstance | undefined {
    if (!this.server) return undefined;
    const { port } = this.server.address() as AddressInfo;
    const [uri] = this.workspaceUris;
    return {
      pid: port,
      httpsPort: port,
      httpPort: 0,
      lspPort: 0,
      csrfToken: this.csrfToken,
      workspaceId: uri && uriToWorkspaceId(uri),
      isHub: this.isHub,
      appDataDir: this.appDataDir,
      source: "process",
    };
  }

  /** Gets another port and another token every time. */
  async start(): Promise<void> {
    this.csrfToken = randomUUID();
    const server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    this.server = server;
  }

  /** The agents stop in the middle, and their steps stay as they are. */
  async stop(): Promise<void> {
    const { server } = this;
    this.server = undefined;
    for (const agent of this.atWork) agent.stop();
    for (const conversation of this.conversations.values()) {
      conversation.status = RUN.idle;
    }
    server?.closeAllConnections();
    await new Promise<void>((resolve) =>
      server ? server.close(() => resolve()) : resolve(),
    );
  }

  /** Queues what the agent does with the next message. */
  next(work: AgentBehavior | FakeWork): void {
    this.queue.push(
      typeof work === "function" ? work : (agent) => play(agent, work),
    );
  }

  addConversation(
    conversation: Partial<FakeConversation> = {},
  ): FakeConversation {
    const id = conversation.id ?? randomUUID();
    const now = new Date().toISOString();
    const added = {
      id,
      trajectoryId: randomUUID(),
      title: "",
      workspaceUri: this.workspaceUris[0],
      status: RUN.idle,
      steps: [],
      createdTime: now,
      lastModifiedTime: now,
      ...conversation,
    };
    this.conversations.set(id, added);
    return added;
  }

  /** The human writes in the Antigravity window. */
  write(id: string, text: string): void {
    this.receive(this.conversations.get(id)!, text);
  }

  /** The human answers in the Antigravity window. */
  answer(id: string, answer: Json): void {
    const { trajectoryId, steps } = this.conversations.get(id)!;
    const stepIndex = steps.findIndex((s) => s.status === STATUS.waiting);
    this.agents.get(id)!.receive({ trajectoryId, stepIndex, ...answer });
  }

  /** The human presses stop, in Porta or in the Antigravity window. */
  cancel(id: string): void {
    this.agents.get(id)?.stop();
  }

  /** The human takes back the message at this position and all after it. */
  undo(id: string, stepIndex: number): void {
    const conversation = this.conversations.get(id)!;
    this.cancel(id);
    conversation.steps = conversation.steps.slice(0, stepIndex);
  }

  bodiesOf(method: string): Json[] {
    return this.requests.flatMap((request) =>
      request.method === method ? [request.body] : [],
    );
  }

  // ── Protocol ──

  private async handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    let payload = "";
    for await (const chunk of req) payload += chunk;
    const reply = (status: number, answer: Json) => {
      if (res.destroyed) return;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(answer));
    };
    if (req.headers["x-codeium-csrf-token"] !== this.csrfToken) {
      return reply(403, { message: "invalid CSRF token" });
    }

    const method = req.url!.slice(req.url!.lastIndexOf("/") + 1);
    const body = JSON.parse(payload) as Json;
    this.requests.push({ method, body });
    try {
      const answer = await this.intercept?.(method, body);
      reply(200, answer ?? this.call(method, body));
    } catch (err) {
      if (err instanceof Disconnect) return void req.socket.destroy();
      const { status = 500, code = "internal", message } = err as Refusal;
      reply(status, { code, message });
    }
  }

  private call(method: string, body: Json): Json {
    switch (method) {
      case "GetWorkspaceInfos":
        return {
          workspaceInfos: this.workspaceUris.map((workspaceUri) => ({
            workspaceUri,
          })),
        };
      case "GetCascadeModelConfigData":
        return {
          clientModelConfigs: Object.entries(this.models).map(
            ([label, model], index, { length }) => ({
              label,
              modelOrAlias: { model },
              isRecommended: index === length - 1 || undefined,
            }),
          ),
        };
      case "GetAllCascadeTrajectories":
        return { trajectorySummaries: this.summaries() };
      case "StartCascade": {
        const workspaceUri = body.workspaceFolderAbsoluteUri;
        return { cascadeId: this.addConversation({ workspaceUri }).id };
      }
    }

    const conversation = this.conversations.get(body.cascadeId);
    if (!conversation) {
      throw new Refusal(404, "not_found", "trajectory not found");
    }
    conversation.isUnloaded = false;
    const { id, status, steps } = conversation;
    switch (method) {
      case "GetCascadeTrajectory":
        return { status, numTotalSteps: steps.length || undefined };
      case "GetCascadeTrajectorySteps": {
        const { brokenStep = -1 } = conversation;
        const window = steps.slice(body.stepOffset);
        if (body.stepOffset <= brokenStep && window.length > 0) {
          const problem = "string field contains invalid UTF-8";
          throw new Refusal(500, "internal", problem);
        }
        const page = fitting(window, body.stepOffset);
        return page.length > 0 ? { steps: page } : {};
      }
      case "SendUserCascadeMessage": {
        if (!body.cascadeConfig?.plannerConfig?.requestedModel?.model) {
          const problem = "neither PlanModel nor RequestedModel specified";
          throw new Refusal(500, "unknown", problem);
        }
        const text = body.items.map((item: Json) => item.text).join("\n");
        this.receive(conversation, text, body.media);
        return {};
      }
      case "HandleCascadeUserInteraction": {
        const agent = this.agents.get(id);
        if (!agent) throw new Refusal(400, "invalid_argument", "not running");
        agent.receive(body.interaction);
        return {};
      }
      case "CancelCascadeInvocation":
        this.cancel(id);
        return {};
      default:
        throw new Refusal(404, "unimplemented", method);
    }
  }

  private summaries(): Json {
    return Object.fromEntries(
      [...this.conversations.values()]
        .filter(({ isUnloaded }) => !isUnloaded)
        .map(({ id, title, steps, workspaceUri, ...rest }) => [
          id,
          {
            ...rest,
            summary: title || undefined,
            stepCount: steps.length || undefined,
            ...newestMessage(steps),
            ...(workspaceUri
              ? { workspaces: [{ workspaceFolderAbsoluteUri: workspaceUri }] }
              : {}),
          },
        ]),
    );
  }

  // ── The agent ──

  /** The step and the new status both appear a moment later. */
  private receive(
    conversation: FakeConversation,
    text: string,
    media: { mimeType: string; inlineData: string }[] = [],
  ): void {
    this.prompts.push(text);
    for (const { mimeType, inlineData } of media)
      this.images.push({ mimeType, data: inlineData });
    const work = this.queue.shift() ?? ((agent) => agent.say("Done."));
    const agent = new FakeAgent(this, conversation, this.waitingStatus);
    this.agents.set(conversation.id, agent);
    void this.run(agent, { items: [{ text }], media }, work);
  }

  private async run(
    agent: FakeAgent,
    userInput: { items: { text: string }[]; media: object[] },
    work: FakeWork,
  ): Promise<void> {
    const { conversation } = agent;
    const { id, steps } = conversation;
    this.atWork.add(agent);
    try {
      await agent.pause(5);
      agent.add({
        type: STEP.user,
        status: STATUS.done,
        userInput,
      });
      const [{ text }] = userInput.items;
      conversation.title ||= text.split("\n")[0].slice(0, 80);
      await agent.pause(this.startMs);
      conversation.status = RUN.running;
      await work(agent);
      await agent.pause();
      conversation.status = RUN.idle;
    } catch (err) {
      if (!this.server) return; // It is gone, and so is its agent.
      if (!agent.signal.aborted) {
        const error = { userErrorMessage: (err as Error).message };
        agent.add({
          type: STEP.error,
          status: STATUS.done,
          errorMessage: { error },
        });
        conversation.status = RUN.error;
        return;
      }
      for (const step of steps) {
        if (step.status !== STATUS.done && step.status !== STATUS.failed) {
          step.status = STATUS.canceled;
        }
      }
      conversation.status = RUN.idle;
    } finally {
      this.atWork.delete(agent);
      if (this.agents.get(id) === agent) this.agents.delete(id);
    }
  }
}

/** Where the newest message is, which every summary says. */
function newestMessage(steps: NativeStep[]): Json {
  const index = steps.map(({ type }) => type).lastIndexOf(STEP.user);
  return index < 0
    ? {}
    : {
        lastUserInputStepIndex: index,
        lastUserInputTime: steps[index].metadata?.createdAt,
      };
}

/** The first steps from `offset` on, as many as one response can hold. */
function fitting(steps: NativeStep[], offset: number): NativeStep[] {
  let room = MAX_RESPONSE_BYTES;
  const end = steps.findIndex(
    (step) => (room -= JSON.stringify(step).length) < 0,
  );
  if (end === 0) {
    const problem = `step at offset ${offset} larger than ${MAX_RESPONSE_BYTES} byte limit`;
    throw new Refusal(500, "internal", problem);
  }
  return end < 0 ? steps : steps.slice(0, end);
}

async function play(agent: FakeAgent, behavior: AgentBehavior): Promise<void> {
  switch (behavior.kind) {
    case "reply":
      return agent.say(behavior.text);
    case "command": {
      const { command, output, text } = behavior;
      const metadata = agent.call("run_command", { CommandLine: command });
      const runCommand = { commandLine: command, commandId: randomUUID() };
      const update = agent.add({
        type: STEP.command,
        status: STATUS.running,
        metadata,
        runCommand,
      });
      await agent.pause();
      update({
        status: STATUS.done,
        runCommand: { ...runCommand, combinedOutput: { full: output } },
      });
      return agent.say(text);
    }
    case "ask_command": {
      const { command, allowed, denied } = behavior;
      const { interaction, update } = await agent.ask({
        type: STEP.command,
        metadata: agent.call("run_command", { CommandLine: command }),
        runCommand: { proposedCommandLine: command, cwd: "/work" },
      });
      const isAllowed = interaction.permission?.allow === true;
      update({
        status: isAllowed ? STATUS.done : STATUS.failed,
        runCommand: { commandLine: command, cwd: "/work" },
      });
      return agent.say(isAllowed ? allowed : denied);
    }
    case "ask_question": {
      const questions = [
        {
          question: behavior.question,
          options: behavior.options.map((text, id) => ({ id: `${id}`, text })),
        },
      ];
      const { interaction, update } = await agent.ask({
        type: STEP.question,
        metadata: agent.call("ask_question"),
        askQuestion: { questions },
      });
      const [response] = interaction.askQuestion.responses;
      update({ status: STATUS.done, askQuestion: { questions: [response] } });
      const [chosen] = response.selectedOptionIds;
      return agent.say(
        response.skipped ? "Skipped" : behavior.options[Number(chosen)],
      );
    }
    case "hang":
    case "crash":
      agent.add({
        type: STEP.response,
        status: STATUS.generating,
        plannerResponse: { modifiedResponse: behavior.partial },
      });
      if (behavior.kind === "hang") return agent.pause(60_000);
      await agent.wasRead();
      return agent.server.stop();
    case "fail":
      throw new Error(behavior.message);
  }
}
