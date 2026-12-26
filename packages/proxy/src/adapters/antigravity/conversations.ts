/** What Porta does with Antigravity conversations, whoever asks for it. */

import type { LSInstance } from "../../discovery.js";
import { messageTracker } from "../../message-tracker.js";
import { extractConversationWorkspaces, getMetadata } from "../../metadata.js";
import {
  conversationAffinity,
  conversationInstanceAffinity,
  discovery,
  getStepCount,
  normalizeWorkspaceId,
  rpc,
  rpcForConversation,
  servesAllProjects,
  uriToWorkspaceId,
} from "../../routing.js";
import { conversationSignals } from "../../signals.js";
import {
  isFullPath,
  isSamePath,
  pathFromUri,
  uriFromPath,
} from "../../file-paths.js";
import { AdapterError } from "../types.js";

/** Every method that works on one conversation takes its ID in the body. */
interface ConversationBody {
  cascadeId: string;
  [field: string]: unknown;
}

// ── Reading ──

export const RUN_STATUS = {
  RUNNING: "CASCADE_RUN_STATUS_RUNNING",
  IDLE: "CASCADE_RUN_STATUS_IDLE",
  ERROR: "CASCADE_RUN_STATUS_ERROR",
  /** The conversation is only on disk, so no agent works on it. */
  UNLOADED: "CASCADE_RUN_STATUS_UNLOADED",
};

interface Trajectory {
  status?: string;
  numTotalSteps?: number;
}

export function fetchTrajectory(
  cascadeId: string,
  targetApp?: string,
): Promise<Trajectory> {
  return readConversation("GetCascadeTrajectory", { cascadeId }, targetApp);
}

/** Returns the steps from an offset on, as many as fit in one response. */
export async function fetchSteps(
  cascadeId: string,
  stepOffset: number,
  targetApp?: string,
  instance?: LSInstance,
): Promise<unknown[]> {
  const { steps } = await readConversation<{ steps?: unknown[] }>(
    "GetCascadeTrajectorySteps",
    { cascadeId, stepOffset },
    targetApp,
    instance,
  );
  return steps ?? [];
}

/** Any Language Server that can load the conversation may answer a read. */
function readConversation<T>(
  method: string,
  body: ConversationBody,
  targetApp?: string,
  instance?: LSInstance,
): Promise<T> {
  return targetApp
    ? rpcForConversation(
        method,
        body.cascadeId,
        body,
        instance,
        true,
        targetApp,
      )
    : rpcForConversation(method, body.cascadeId, body, instance, true);
}

// ── Starting ──

interface NewConversation {
  /** File URI of the project. Left out, the only known project is used. */
  workspaceUri?: string;
  /** Every folder of the project. Left out, it is only `workspaceUri`. */
  workspaceUris?: string[];
  /** Path of the project, for callers that do not know its URI. */
  folder?: string;
  fileAccessGranted: boolean;
  /** More fields for the native request. */
  fields?: Record<string, unknown>;
}

/** The project is not open in any Antigravity window. */
export class WorkspaceNotOpenError extends AdapterError {
  readonly workspaceUri: string;

  constructor(workspaceUri: string) {
    super(
      "agent_unavailable",
      "No Language Server found for this workspace. Open the project in Antigravity first.",
    );
    this.workspaceUri = workspaceUri;
  }
}

export async function startConversation(
  request: NewConversation,
  targetApp?: string,
): Promise<{ cascadeId?: string }> {
  const { fileAccessGranted, fields = {} } = request;
  let { workspaceUri, workspaceUris = [] } = request;

  const instances = await discovery.getInstances(false, targetApp);
  if (instances.length === 0) {
    throw new AdapterError(
      "agent_unavailable",
      targetApp
        ? `No running Language Server found for ${targetApp}.`
        : "No running Language Server found.",
    );
  }

  let instance: LSInstance | undefined = instances[0];
  workspaceUri ??= workspaceUris[0];
  if (request.folder)
    workspaceUri ??= await uriOfFolder(request.folder, instances);
  if (workspaceUri) {
    instance = findWorkspaceOwner(instances, workspaceUri);
    if (!instance) throw new WorkspaceNotOpenError(workspaceUri);
  } else {
    workspaceUri = await discoverSingleWorkspaceUri(instances);
  }
  if (workspaceUri && workspaceUris.length === 0)
    workspaceUris = [workspaceUri];

  const conversation = await rpc.call<{ cascadeId?: string }>(
    "StartCascade",
    {
      ...fields,
      metadata: await getMetadata(fileAccessGranted),
      source:
        typeof fields.source === "string"
          ? fields.source
          : "CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT",
      ...(workspaceUri ? { workspaceFolderAbsoluteUri: workspaceUri } : {}),
      ...(workspaceUris.length > 0 ? { workspaceUris } : {}),
    },
    instance,
  );

  const { cascadeId } = conversation;
  if (cascadeId) {
    const workspaceId = workspaceUri
      ? uriToWorkspaceId(workspaceUri)
      : instance.workspaceId;
    if (workspaceId) conversationAffinity.set(cascadeId, workspaceId);
    if (servesAllProjects(instance)) {
      conversationInstanceAffinity.set(cascadeId, instance);
    }
    conversationSignals.emit("activate", cascadeId);
  }
  return conversation;
}

/**
 * Every window can read a conversation, but only one with its project open, or
 * a hub, can go on with it. Returns false when there is none.
 *
 * @param holder The Language Server that has the conversation in memory.
 */
export async function useOwnWindow(
  cascadeId: string,
  workspaceUri: string,
  holder?: LSInstance,
): Promise<boolean> {
  const instances = await discovery.getInstances();
  const suitable = instances.filter(
    (instance) =>
      servesAllProjects(instance) || hasOpen(instance, workspaceUri),
  );
  const window =
    suitable.find(
      ({ pid, httpsPort }) =>
        pid === holder?.pid && httpsPort === holder.httpsPort,
    ) ?? findWorkspaceOwner(suitable, workspaceUri);
  if (window) conversationInstanceAffinity.set(cascadeId, window);
  return suitable.length > 0;
}

/** Falls back to a Language Server for all projects, if there is only one. */
function findWorkspaceOwner(
  instances: LSInstance[],
  workspaceUri: string,
): LSInstance | undefined {
  const owner = instances.find((one) => hasOpen(one, workspaceUri));
  if (owner) return owner;
  const unscoped = instances.filter(servesAllProjects);
  return unscoped.length === 1 ? unscoped[0] : undefined;
}

function hasOpen({ workspaceId }: LSInstance, workspaceUri: string): boolean {
  return (
    !!workspaceId &&
    normalizeWorkspaceId(workspaceId) ===
      normalizeWorkspaceId(uriToWorkspaceId(workspaceUri))
  );
}

async function discoverSingleWorkspaceUri(
  instances: LSInstance[],
): Promise<string | undefined> {
  const known = await knownWorkspaceUris(instances);
  return known.length === 1 ? known[0] : undefined;
}

/** One folder can have several URIs, and Antigravity compares them as text. */
async function uriOfFolder(
  folder: string,
  instances: LSInstance[],
): Promise<string> {
  if (!isFullPath(folder)) {
    throw new AdapterError(
      "agent_error",
      `"${folder}" is not a full path. Give the whole path of the project folder.`,
    );
  }
  const known = (await knownWorkspaceUris(instances)).find((uri) =>
    isSamePath(pathFromUri(uri) ?? "", folder),
  );
  return known ?? uriFromPath(folder);
}

async function knownWorkspaceUris(instances: LSInstance[]): Promise<string[]> {
  const byWorkspaceId = new Map<string, string>();
  const addUri = (uri: string | undefined) => {
    if (!uri) return;
    byWorkspaceId.set(normalizeWorkspaceId(uriToWorkspaceId(uri)), uri);
  };

  await Promise.allSettled(
    instances.map(async (inst) => {
      try {
        const data = (await rpc.call("GetWorkspaceInfos", {}, inst)) as {
          workspaceInfos?: { workspaceUri?: string }[];
        };
        for (const info of data.workspaceInfos ?? []) addUri(info.workspaceUri);
      } catch {
        // Fallback below can still recover workspace metadata from summaries.
      }
    }),
  );

  await Promise.allSettled(
    instances.map(async (inst) => {
      try {
        const data = await rpc.call<{
          trajectorySummaries?: Record<string, Record<string, unknown>>;
        }>("GetAllCascadeTrajectories", {}, inst);
        for (const summary of Object.values(data.trajectorySummaries ?? {})) {
          for (const workspace of extractConversationWorkspaces(summary)) {
            addUri(workspace.workspaceFolderAbsoluteUri);
          }
        }
      } catch {
        // If summaries are unavailable, keep whatever GetWorkspaceInfos found.
      }
    }),
  );

  return [...byWorkspaceId.values()];
}

// ── Changing ──

interface ModelChoice {
  /** The name that Antigravity shows. */
  label?: string;
  modelOrAlias?: { model?: string };
  isRecommended?: boolean;
}

/**
 * The ID of a model that is given by its name or its ID. Without one, it is the
 * model that Antigravity's own picker starts with. Every Language Server has
 * models of its own, so this asks the one that gets the message.
 */
export async function findModel(
  cascadeId: string,
  wanted?: string,
): Promise<string | undefined> {
  const { defaultOverrideModelConfig, clientModelConfigs = [] } =
    await rpcForConversation<{
      defaultOverrideModelConfig?: ModelChoice;
      clientModelConfigs?: ModelChoice[];
    }>("GetCascadeModelConfigData", cascadeId);
  const choice = wanted
    ? clientModelConfigs.find(({ label, modelOrAlias }) =>
        [label, modelOrAlias?.model].some(
          (name) => name?.toLowerCase() === wanted.toLowerCase(),
        ),
      )
    : (defaultOverrideModelConfig ??
      clientModelConfigs.find(({ isRecommended }) => isRecommended));
  if (wanted && !choice) {
    const names = clientModelConfigs.flatMap(({ label }) => label ?? []);
    throw new AdapterError(
      "agent_error",
      `Antigravity has no model "${wanted}". Choose from: ${names.join(", ")}.`,
    );
  }
  return choice?.modelOrAlias?.model;
}

interface OutgoingMessage {
  /** Native message parts, such as `{ text }`. */
  items: unknown;
  media?: unknown[];
  model?: string;
  plannerType?: string;
  fileAccessGranted: boolean;
  /** Comes back on the step, so a client can find its optimistic copy. */
  clientMessageId?: string;
}

/**
 * Sends a message. Call it inside `runConversationMutation`, so messages reach
 * the Language Server in the order they were sent.
 */
export async function sendMessage(
  cascadeId: string,
  message: OutgoingMessage,
  targetApp?: string,
): Promise<unknown> {
  const send = await prepareMessage(cascadeId, message, targetApp);
  return send();
}

/** Does everything up to the point where a message can no longer be stopped. */
export async function prepareMessage(
  cascadeId: string,
  message: OutgoingMessage,
  targetApp?: string,
): Promise<() => Promise<unknown>> {
  const { items, media, model, plannerType, clientMessageId } = message;
  const { count: stepCount, instance } = await getStepCount(
    cascadeId,
    undefined,
    false,
    targetApp,
  );
  // Without an instance, the count is unknown.
  if (instance) messageTracker.expectMessage(cascadeId, stepCount);

  const body: Record<string, unknown> = {
    metadata: await getMetadata(message.fileAccessGranted),
    cascadeId,
    items,
    ...(media?.length ? { media } : {}),
  };
  if (model || plannerType) {
    body.cascadeConfig = {
      plannerConfig: {
        plannerTypeConfig:
          plannerType === "planning"
            ? { planning: {} }
            : { conversational: {} },
        ...(model ? { requestedModel: { model } } : {}),
      },
    };
  }

  return async () => {
    // Before the call, so the streams already poll when the first step appears.
    conversationSignals.emit("activate", cascadeId);

    const method = "SendUserCascadeMessage";
    const response = await (targetApp
      ? rpcForConversation(method, cascadeId, body, instance, false, targetApp)
      : rpcForConversation(method, cascadeId, body, instance));
    if (clientMessageId) {
      messageTracker.trackPendingMessage(cascadeId, clientMessageId, stepCount);
    }
    return response;
  };
}

export function cancelConversation(
  cascadeId: string,
  targetApp?: string,
): Promise<unknown> {
  return askOwner("CancelCascadeInvocation", { cascadeId }, targetApp);
}

/**
 * Makes this step the last one. Antigravity also puts back the files that the
 * agent has changed since. Call it inside `runConversationMutation`.
 */
export async function revertTo(
  cascadeId: string,
  stepIndex: number,
  targetApp?: string,
): Promise<unknown> {
  const metadata = await getMetadata(true);
  const response = await askOwner(
    "RevertToCascadeStep",
    { cascadeId, stepIndex, metadata },
    targetApp,
  );
  messageTracker.clearConversation(cascadeId);
  conversationSignals.emit("activate", cascadeId);
  return response;
}

/** Passes on what `buildInteraction` made of the human's answer. */
export async function answerInteraction(
  cascadeId: string,
  interaction: Record<string, unknown>,
  targetApp?: string,
): Promise<unknown> {
  // The field is "interaction", not "userInteraction". It needs trajectoryId
  // and stepIndex next to the answer.
  const response = await askOwner(
    "HandleCascadeUserInteraction",
    { cascadeId, interaction },
    targetApp,
  );
  // The agent goes on now, so the streams have to look again.
  conversationSignals.emit("activate", cascadeId);
  return response;
}

/**
 * Only the Language Server that owns a conversation may change it. What others
 * know of it can be out of date.
 */
export function askOwner<T = unknown>(
  method: string,
  body: ConversationBody,
  targetApp?: string,
): Promise<T> {
  return targetApp
    ? rpcForConversation(
        method,
        body.cascadeId,
        body,
        undefined,
        false,
        targetApp,
      )
    : rpcForConversation(method, body.cascadeId, body);
}
