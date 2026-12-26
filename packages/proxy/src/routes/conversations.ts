/**
 * /api/conversations/* routes
 */

import type { Context, Hono } from "hono";
import { answerRequest } from "../adapters/antigravity/answers.js";
import { InvalidApprovalError } from "../adapters/antigravity/approvals.js";
import {
  WorkspaceNotOpenError,
  answerInteraction,
  askOwner,
  cancelConversation,
  fetchTrajectory,
  revertTo,
  sendMessage,
  startConversation,
} from "../adapters/antigravity/conversations.js";
import {
  MAX_CONVERSATIONS,
  findOnDisk,
  loadFromDisk,
} from "../adapters/antigravity/disk.js";
import {
  WindowTranslator,
  readStepPage,
  type StepRange,
} from "../adapters/antigravity/transcript.js";
import { AdapterError } from "../adapters/types.js";
import type {
  RespondToConversationApproval,
  TranscriptPage,
} from "../contract/index.js";
import { CONTRACT_VERSION } from "../contract/version.js";
import {
  discovery,
  rpc,
  conversationAffinity,
  uriToWorkspaceId,
  normalizeWorkspaceId,
  extractTargetAppDataDir,
  servesAllProjects,
} from "../routing.js";
import {
  getMetadata,
  getPrimaryWorkspaceUri,
  withNormalizedConversationWorkspaces,
  getProjectNameMap,
} from "../metadata.js";
import { handleRPCError } from "../errors.js";
import { readableTitle } from "../hub/prompt.js";
import { runConversationMutation } from "../conversation-mutations.js";
import { messageTracker } from "../message-tracker.js";

interface ConversationCandidate {
  id: string;
  modifiedAt: number;
  summary: Record<string, unknown>;
}

function parseConversationTime(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return 0;

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function compareConversationCandidates(
  a: ConversationCandidate,
  b: ConversationCandidate,
): number {
  return b.modifiedAt - a.modifiedAt || a.id.localeCompare(b.id);
}

/** Antigravity may name a conversation after a prompt that Porta wrote. */
function withReadableTitle(
  summary: Record<string, unknown>,
): Record<string, unknown> {
  const { summary: title } = summary;
  return typeof title === "string"
    ? { ...summary, summary: readableTitle(title) }
    : summary;
}

function requestedWorkspaceUris(body: Record<string, unknown>): string[] {
  if (!Array.isArray(body.workspaceUris)) return [];
  return body.workspaceUris.filter(
    (uri): uri is string => typeof uri === "string" && uri.length > 0,
  );
}

/** `/steps` and `/items` take the same query parameters. */
function stepRange(c: Context): StepRange {
  const number = (name: string) => {
    const value = c.req.query(name);
    return value ? parseInt(value, 10) : undefined;
  };
  return {
    offset: number("offset"),
    limit: number("limit"),
    tail: number("tail"),
  };
}

export function registerConversationRoutes(app: Hono): void {
  app.get("/api/conversations", async (c) => {
    try {
      const targetApp = extractTargetAppDataDir(c);
      const projectNameMap = await getProjectNameMap();
      const instances = await discovery.getInstances(false, targetApp);
      const merged: Record<string, Record<string, unknown>> = {};

      // Build normalized set of workspaceIds served by running LS instances.
      // Normalization handles format differences between CLI --workspace_id
      // (e.g. file_e_3A_Work_novels) and URI-derived IDs (e.g. file_E:_Work_novels).
      const knownWsIds = new Set(
        instances
          .map((i) => i.workspaceId)
          .filter(Boolean)
          .map((id) => normalizeWorkspaceId(id!)),
      );

      await Promise.allSettled(
        instances.map(async (inst) => {
          try {
            const data = await rpc.call<{
              trajectorySummaries: Record<string, Record<string, unknown>>;
            }>("GetAllCascadeTrajectories", {}, inst);
            const summaries = data.trajectorySummaries ?? {};
            for (const [id, summary] of Object.entries(summaries)) {
              const normalizedSummary =
                withNormalizedConversationWorkspaces(summary);

              const projectId = (normalizedSummary.trajectoryMetadata as any)?.projectId;
              if (projectId) {
                const projectName = projectNameMap.get(projectId);
                if (projectName) {
                  (normalizedSummary as any).projectName = projectName;
                }
              }

              const wsUri = getPrimaryWorkspaceUri(normalizedSummary);
              if (wsUri) {
                conversationAffinity.set(id, uriToWorkspaceId(wsUri));
              }

              // Skip conversations whose workspace isn't served by any scoped
              // running LS. Antigravity 2.x exposes a hub LS for all projects:
              // GetWorkspaceInfos has only the folder that it was started
              // with, or none, but GetAllCascadeTrajectories contains
              // conversations of the others, too. These must pass through.
              if (
                !servesAllProjects(inst) &&
                wsUri &&
                !knownWsIds.has(normalizeWorkspaceId(uriToWorkspaceId(wsUri)))
              )
                continue;

              // NOTE: We intentionally do NOT inject the LS's workspace URI
              // into conversations that lack one. With warm-up loading .pb
              // files onto all LSes, the loading LS is not necessarily the
              // owner. Instead, we rely on the .pb itself containing the
              // correct workspace metadata — once warm-up loads it, the LS
              // returns it with genuine metadata on the next poll cycle.

              const existing = merged[id];
              const newCount = (normalizedSummary.stepCount as number) ?? 0;
              const oldCount = (existing?.stepCount as number) ?? -1;
              if (!existing || newCount > oldCount) {
                merged[id] = normalizedSummary;
              }
            }
          } catch {
            // Skip unreachable instances
          }
        }),
      );

      // Update affinity cache from merged results
      for (const [id, summary] of Object.entries(merged)) {
        const wsUri = getPrimaryWorkspaceUri(summary);
        if (wsUri) {
          conversationAffinity.set(id, uriToWorkspaceId(wsUri));
        }
        // NOTE: We intentionally do NOT learn affinity from the LS that returned
        // the summary when the conversation has no workspace metadata. With warm-up,
        // the owning LS is not necessarily the one that returned the summary.
        // Affinity is only learned from genuine workspace metadata in the
        // conversation itself — either from the .pb or from the LS that
        // originally created it.
      }

      // Also scan disk for conversations in the app-data tree used by the
      // running LS instances.
      const targetDirs = targetApp
        ? [targetApp]
        : instances.map((inst) => inst.appDataDir);
      const diskIds = await findOnDisk(targetDirs);

      // Rank LS and disk-only conversations together before applying the cap.
      const candidates: ConversationCandidate[] = [];

      for (const [id, summary] of Object.entries(merged)) {
        candidates.push({
          id,
          modifiedAt: parseConversationTime(summary.lastModifiedTime),
          summary: withReadableTitle(summary),
        });
      }

      for (const diskId of diskIds) {
        if (!merged[diskId.id]) {
          let injectedWorkspaces: { workspaceFolderAbsoluteUri: string }[] = [];
          const wsId = conversationAffinity.get(diskId.id);
          if (wsId && wsId.startsWith("file_")) {
            const uri = wsId.replace(/^file_/, "file:///").replace(/_/g, "/");
            injectedWorkspaces = [{ workspaceFolderAbsoluteUri: uri }];
          }

          candidates.push({
            id: diskId.id,
            modifiedAt: parseConversationTime(diskId.mtime),
            summary: {
              summary: diskId.id.slice(0, 8) + "…",
              stepCount: 0,
              status: "CASCADE_RUN_STATUS_UNLOADED",
              lastModifiedTime: diskId.mtime,
              createdTime: diskId.mtime,
              trajectoryId: "",
              workspaces: injectedWorkspaces,
              _diskOnly: true,
            },
          });
        }
      }

      candidates.sort(compareConversationCandidates);

      const finalMerged: Record<string, Record<string, unknown>> = {};
      const diskOnlyIds: string[] = [];

      for (const candidate of candidates.slice(0, MAX_CONVERSATIONS)) {
        finalMerged[candidate.id] = candidate.summary;
        if (candidate.summary._diskOnly) {
          diskOnlyIds.push(candidate.id);
        }
      }

      // Background warm-up: touch disk-only conversations so each LS loads
      // them from .pb files. Once loaded, GetAllCascadeTrajectories returns
      // them with proper workspace metadata on the next poll cycle.
      void loadFromDisk(diskOnlyIds, instances);

      return c.json({ trajectorySummaries: finalMerged });
    } catch (err) {
      return handleRPCError(c, err);
    }
  });

  app.get("/api/conversations/:id", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      return c.json(await fetchTrajectory(id, targetApp));
    } catch (err) {
      return handleRPCError(c, err);
    }
  });

  app.get("/api/conversations/:id/items", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      const { offset, steps, stepCount } = await readStepPage(
        id,
        stepRange(c),
        targetApp,
      );
      const translator = new WindowTranslator(id, targetApp);
      const page: TranscriptPage = {
        contractVersion: CONTRACT_VERSION,
        offset,
        items: await translator.translate(offset, steps),
        total: stepCount,
      };
      return c.json(page);
    } catch (err) {
      return handleRPCError(c, err);
    }
  });

  /** Native steps, for web apps from before the contract. */
  app.get("/api/conversations/:id/steps", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      return c.json(await readStepPage(id, stepRange(c), targetApp));
    } catch (err) {
      return handleRPCError(c, err);
    }
  });

  app.post("/api/conversations", async (c) => {
    try {
      const body = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<
        string,
        unknown
      >;
      const { workspaceFolderAbsoluteUri } = body;
      const conversation = await startConversation(
        {
          workspaceUri:
            typeof workspaceFolderAbsoluteUri === "string"
              ? workspaceFolderAbsoluteUri
              : undefined,
          workspaceUris: requestedWorkspaceUris(body),
          fileAccessGranted: !!body.fileAccessGranted,
          fields: body,
        },
        extractTargetAppDataDir(c),
      );
      return c.json(conversation, 201);
    } catch (err) {
      if (err instanceof WorkspaceNotOpenError) {
        return c.json({ error: err.message, detail: err.workspaceUri }, 503);
      }
      if (err instanceof AdapterError) {
        return c.json({ error: err.message }, 503);
      }
      return handleRPCError(c, err);
    }
  });

  app.post("/api/conversations/:id/messages", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      return await runConversationMutation(id, async () => {
        const body = await c.req.json();
        const { items, model, media, plannerType, clientMessageId } = body;
        const data = await sendMessage(
          id,
          {
            items,
            media: Array.isArray(media) ? media : undefined,
            model,
            plannerType,
            fileAccessGranted: !!body.fileAccessGranted,
            clientMessageId:
              typeof clientMessageId === "string" ? clientMessageId : undefined,
          },
          targetApp,
        );
        return c.json(data);
      });
    } catch (err) {
      return handleRPCError(c, err);
    }
  });

  // ── Stop ──

  app.post("/api/conversations/:id/stop", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      return c.json(await cancelConversation(id, targetApp));
    } catch (err) {
      return handleRPCError(c, err);
    }
  });

  // ── Delete ──

  app.delete("/api/conversations/:id", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      return await runConversationMutation(id, async () => {
        const metadata = await getMetadata(true);
        const data = await askOwner(
          "DeleteCascadeTrajectory",
          { metadata, cascadeId: id },
          targetApp,
        );
        messageTracker.clearConversation(id);
        return c.json(data);
      });
    } catch (err) {
      return handleRPCError(c, err);
    }
  });

  // ── Approvals ──

  app.post("/api/conversations/:id/approvals", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      const body: Partial<RespondToConversationApproval> | null = await c.req
        .json()
        .catch(() => null);
      const { approvalId, response } = body ?? {};
      return c.json(await answerRequest(id, approvalId, response, targetApp));
    } catch (err) {
      if (err instanceof InvalidApprovalError) {
        return c.json({ error: err.message }, 400);
      }
      return handleRPCError(c, err);
    }
  });

  // The next three endpoints are for web apps from before the contract. They do
  // not say what the human saw, so nothing can be compared with it.

  app.post("/api/conversations/:id/file-permission", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      const body = await c.req.json();
      const { trajectoryId, stepIndex, allow, scope, absolutePathUri } = body;

      if (
        !trajectoryId ||
        stepIndex === undefined ||
        absolutePathUri === undefined
      ) {
        return c.json(
          {
            error:
              "Missing required fields: trajectoryId, stepIndex, absolutePathUri",
          },
          400,
        );
      }

      const interaction = {
        trajectoryId,
        stepIndex: Number(stepIndex),
        filePermission: {
          allow: !!allow,
          scope: Number(scope) || 0,
          absolutePathUri,
        },
      };
      return c.json(await answerInteraction(id, interaction, targetApp));
    } catch (err) {
      return handleRPCError(c, err);
    }
  });

  app.post("/api/conversations/:id/command-action", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      const body = await c.req.json();
      const { trajectoryId, stepIndex, approved } = body;

      if (!trajectoryId || stepIndex === undefined) {
        return c.json(
          {
            error:
              "Missing required fields: trajectoryId, stepIndex",
          },
          400,
        );
      }

      // requestedInteraction.permission always expects interaction.permission,
      // including web/tool access requests.
      const interaction = {
        trajectoryId,
        stepIndex: Number(stepIndex),
        permission: { allow: !!approved },
      };
      return c.json(await answerInteraction(id, interaction, targetApp));
    } catch (err) {
      return handleRPCError(c, err);
    }
  });

  app.post("/api/conversations/:id/ask-question", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      const body = await c.req.json();
      const { trajectoryId, stepIndex, responses, cancelled } = body;

      if (!trajectoryId || stepIndex === undefined) {
        return c.json(
          {
            error: "Missing required fields: trajectoryId, stepIndex",
          },
          400,
        );
      }

      const interaction = {
        trajectoryId,
        stepIndex: Number(stepIndex),
        askQuestion: {
          responses: Array.isArray(responses) ? responses : [],
          cancelled: !!cancelled,
        },
      };
      return c.json(await answerInteraction(id, interaction, targetApp));
    } catch (err) {
      return handleRPCError(c, err);
    }
  });

  // ── Revert ──

  app.post("/api/conversations/:id/revert", async (c) => {
    const id = c.req.param("id");
    const targetApp = extractTargetAppDataDir(c);
    try {
      return await runConversationMutation(id, async () => {
        const { stepIndex } = await c.req.json();
        return c.json(await revertTo(id, stepIndex, targetApp));
      });
    } catch (err) {
      return handleRPCError(c, err);
    }
  });
}
