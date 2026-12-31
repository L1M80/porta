/** /api/threads: shared threads. The hub decides, this only translates. */

import { Hono } from "hono";
import type {
  AgentInvite,
  CreateThreadRequest,
  DiscussionRequest,
  DiscussionSettings,
  InviteRequest,
  MessageReply,
  PinArtifactRequest,
  PostMessageRequest,
  ProjectRef,
  RespondToApprovalRequest,
  ShareMessagesRequest,
  ShareSelection,
  StartTaskRequest,
  TaskFields,
  TaskRequest,
  ThreadResponse,
  UpdateParticipantRequest,
  UpdateThreadRequest,
} from "../contract/index.js";
import { CONTRACT_VERSION } from "../contract/version.js";
import {
  accessLevel,
  effortLevel,
  approvalResponse,
  attachment,
} from "../contract-parsers.js";
import type { ThreadHub } from "../hub/thread-hub.js";
import type { ProjectStore } from "../projects.js";
import {
  count,
  flag,
  limitedText,
  list,
  matching,
  nullable,
  number,
  object,
  oneOf,
  optional,
  text,
  variant,
} from "../parse.js";
import { handleHubError, limitMessage, readBody, readNumber } from "./guard.js";

const identifier = matching(
  /^[A-Za-z0-9][\w.:/@[\]-]{0,199}$/,
  "a valid ID or name",
);
/** Antigravity's look like "Gemini 3.1 Pro (High)". None is an option. */
const modelName = matching(
  /^[\p{L}\p{N}][^\p{C}]{0,199}$/u,
  "a valid ID or name",
);
const messageIds = list(identifier);
const pinArtifact = object<PinArtifactRequest>({
  runId: identifier,
  itemId: optional(limitedText(4096)),
  childId: optional(limitedText(4096)),
  agentIndex: optional(count),
  taskId: optional(identifier),
  newTask: optional(limitedText(200)),
});
const taskRef = { id: identifier, revision: count };
const fields = object<TaskFields>({
  title: limitedText(200),
  description: optional(limitedText(4_096)),
  parentId: optional(identifier),
  dependsOn: list(identifier, 100),
  driverId: optional(identifier),
  reviewerId: optional(identifier),
  paths: list(limitedText(1_024), 100),
});
const taskRequest = variant<"action", TaskRequest>("action", {
  create: object({ fields, clientTaskId: optional(identifier) }),
  edit: object({ ...taskRef, fields }),
  finish: object(taskRef),
  reopen: object(taskRef),
  remove: object(taskRef),
});
const startTask = object<StartTaskRequest>({
  ...taskRef,
  role: oneOf({ driver: true, reviewer: true }),
  participantId: identifier,
  clientMessageId: identifier,
  text,
});
const name = limitedText(500);
const path = limitedText(4_096);

const agentInvite = {
  driver: optional(flag),
  environmentId: identifier,
  adapterId: identifier,
  nativeSessionId: optional(identifier),
  cwd: optional(path),
  model: optional(modelName),
  effort: optional(effortLevel),
  access: optional(accessLevel),
};

const postMessage = object<PostMessageRequest>({
  text,
  images: optional(list(attachment)),
  clientMessageId: identifier,
  to: optional(list(identifier)),
  parallel: optional(flag),
  volunteers: optional(flag),
  followUp: optional(
    object<NonNullable<PostMessageRequest["followUp"]>>({
      mode: oneOf({ steer: true, interrupt: true }),
      runIds: list(identifier, 20),
    }),
  ),
  replyTo: optional(
    object<MessageReply>({ messageId: identifier, quote: optional(text) }),
  ),
});

const createThread = object<CreateThreadRequest>({
  title: optional(name),
  project: optional(object<ProjectRef>({ name, path: optional(path) })),
  agents: list(object<AgentInvite>(agentInvite), 20),
  message: optional(postMessage),
});

const invite = object<InviteRequest>({
  ...agentInvite,
  share: variant<"mode", ShareSelection>("mode", {
    thread: object({}),
    none: object({}),
    all: object({}),
    selected: object({ messageIds }),
  }),
});

const discussionSettings = object<DiscussionSettings>({
  open: optional(flag),
  roundRobin: optional(flag),
  autoGoals: optional(flag),
  goal: optional(limitedText(4_096)),
  maxTurns: optional(count),
  durationMinutes: optional(count),
  tokenBudget: optional(count),
  minConfidence: optional(number),
});

const discussion = variant<"action", DiscussionRequest>("action", {
  start: discussionSettings,
  change: discussionSettings,
  pause: object({}),
  newMessages: object({}),
  resume: object({}),
  resumePrevious: object({}),
  stop: object({}),
});

export function threadRoutes(hub: ThreadHub, projects?: ProjectStore): Hono {
  const app = new Hono();
  app.use("*", limitMessage);
  app.onError(handleHubError);

  app.get("/", (c) => {
    const query = c.req.query("q")?.trim();
    if (query) return c.json({ threads: hub.search(query) });
    return c.json({ threads: hub.list(), ...projects?.sidebar() });
  });

  app.post("/", async (c) => {
    const result = await hub.create(await readBody(c, createThread));
    return c.json(result, result.created ? 201 : 200);
  });

  app.get("/:id", (c) => {
    const id = c.req.param("id");
    const limit = readNumber(c, "limit", { fallback: 100, min: 1, max: 500 });
    const from = readNumber(c, "from", {
      fallback: 0,
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
    });
    const response: ThreadResponse = {
      contractVersion: CONTRACT_VERSION,
      ...hub.snapshot(id, limit, from),
    };
    // News from the agents' own clients follow over the WebSocket.
    void hub.refresh(id);
    return c.json(response);
  });

  app.patch("/:id", async (c) => {
    const { title } = await readBody(
      c,
      object<UpdateThreadRequest>({ title: name }),
    );
    hub.rename(c.req.param("id"), title);
    return c.json({ ok: true });
  });

  app.delete("/:id", (c) => {
    hub.delete(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.get("/:id/messages", (c) => {
    const before = readNumber(c, "before", {
      fallback: Number.MAX_SAFE_INTEGER,
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
    });
    const limit = readNumber(c, "limit", { fallback: 100, min: 1, max: 500 });
    return c.json(hub.messagesBefore(c.req.param("id"), before, limit));
  });

  app.post("/:id/artifacts", async (c) => {
    const body = await readBody(c, pinArtifact);
    return c.json({ artifact: hub.pinArtifact(c.req.param("id"), body) });
  });

  app.get("/:id/artifacts/:pin", (c) => {
    return c.json({
      text: hub.artifact(c.req.param("id"), c.req.param("pin")),
    });
  });

  app.delete("/:id/artifacts/:pin", (c) => {
    hub.unpinArtifact(c.req.param("id"), c.req.param("pin"));
    return c.json({ ok: true });
  });

  app.post("/:id/tasks", async (c) => {
    const request = await readBody(c, taskRequest);
    return c.json({ task: hub.task(c.req.param("id"), request) });
  });

  app.post("/:id/tasks/start", async (c) => {
    const request = await readBody(c, startTask);
    return c.json({ message: hub.startTask(c.req.param("id"), request) });
  });

  app.post("/:id/messages", async (c) => {
    const message = hub.post(c.req.param("id"), await readBody(c, postMessage));
    return c.json({ message });
  });

  app.get("/:id/images/:imageId", (c) => {
    const { id, imageId } = c.req.param();
    const { mimeType, data } = hub.image(id, imageId);
    return c.body(new Uint8Array(data), 200, {
      "content-type": mimeType,
      "x-content-type-options": "nosniff",
      // The ID never stands for another picture. A deleted one still has to
      // disappear from the devices some day.
      "cache-control": "private, max-age=604800, immutable",
    });
  });

  app.post("/:id/participants", async (c) => {
    const participant = await hub.invite(
      c.req.param("id"),
      await readBody(c, invite),
    );
    return c.json({ participant }, 201);
  });

  app.patch("/:id/participants/:participantId", async (c) => {
    const request = await readBody(
      c,
      object<UpdateParticipantRequest>({
        access: optional(accessLevel),
        driver: optional(flag),
        fullAccessInDiscussion: optional(flag),
        model: optional(nullable(modelName)),
        effort: optional(nullable(effortLevel)),
      }),
    );
    const { id, participantId } = c.req.param();
    return c.json({
      participant: hub.updateParticipant(id, participantId, request),
    });
  });

  app.delete("/:id/participants/:participantId", async (c) => {
    const { id, participantId } = c.req.param();
    await hub.removeParticipant(id, participantId);
    return c.json({ ok: true });
  });

  app.post("/:id/participants/:participantId/share", async (c) => {
    const request = await readBody(
      c,
      object<ShareMessagesRequest>({ messageIds }),
    );
    const { id, participantId } = c.req.param();
    hub.share(id, participantId, request.messageIds);
    return c.json({ ok: true });
  });

  app.get("/:id/runs/:runId/activity", (c) => {
    const { id, runId } = c.req.param();
    return c.json({ activity: hub.activity(id, runId) });
  });

  app.post("/:id/runs/:runId/cancel", async (c) => {
    const { id, runId } = c.req.param();
    await hub.cancelRun(id, runId);
    return c.json({ ok: true });
  });

  app.post("/:id/runs/:runId/retry", (c) => {
    const { id, runId } = c.req.param();
    return c.json({ run: hub.retryRun(id, runId) });
  });

  app.post("/:id/approvals/:approvalId", async (c) => {
    const { response } = await readBody(
      c,
      object<RespondToApprovalRequest>({ response: approvalResponse }),
    );
    const { id, approvalId } = c.req.param();
    await hub.respond(id, approvalId, response);
    return c.json({ ok: true });
  });

  app.post("/:id/discussion", async (c) => {
    hub.discuss(c.req.param("id"), await readBody(c, discussion));
    return c.json({ ok: true });
  });

  return app;
}
