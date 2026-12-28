/**
 * /api/workspaces route
 */

import type { Hono } from "hono";
import { discovery, rpc } from "../routing.js";
import { handleRPCError } from "../errors.js";
import { extractConversationWorkspaces } from "../metadata.js";

export function registerWorkspaceRoutes(app: Hono): void {
  app.get("/api/workspaces", async (c) => {
    try {
      const instances = await discovery.getInstances();
      /**
       * The start page opens the first project, so the answers have to be in
       * the order of the Language Servers, whoever is faster.
       */
      const askAll = <T>(method: string): Promise<(T | undefined)[]> =>
        Promise.all(
          instances.map((instance) =>
            rpc.call<T>(method, {}, instance).catch(() => undefined),
          ),
        );
      const workspaceMap = new Map<
        string,
        { workspaceUri: string; gitRootUri?: string }
      >();
      let homeDirPath = "";
      let homeDirUri = "";

      const infos = await askAll<{
        homeDirPath?: string;
        homeDirUri?: string;
        workspaceInfos?: { workspaceUri: string; gitRootUri?: string }[];
      }>("GetWorkspaceInfos");
      for (const data of infos) {
        if (data?.homeDirPath) homeDirPath = data.homeDirPath;
        if (data?.homeDirUri) homeDirUri = data.homeDirUri;
        for (const info of data?.workspaceInfos ?? []) {
          workspaceMap.set(info.workspaceUri, info);
        }
      }

      // A hub of Antigravity 2.x only knows its projects from its conversations.
      const conversations = await askAll<{
        trajectorySummaries?: Record<string, Record<string, unknown>>;
      }>("GetAllCascadeTrajectories");
      for (const summary of conversations.flatMap((data) =>
        Object.values(data?.trajectorySummaries ?? {}),
      )) {
        for (const workspace of extractConversationWorkspaces(summary)) {
          const workspaceUri = workspace.workspaceFolderAbsoluteUri;
          if (!workspaceUri || workspaceMap.has(workspaceUri)) continue;
          workspaceMap.set(workspaceUri, {
            workspaceUri,
            ...(workspace.gitRootAbsoluteUri
              ? { gitRootUri: workspace.gitRootAbsoluteUri }
              : {}),
          });
        }
      }

      return c.json({
        homeDirPath,
        homeDirUri,
        workspaceInfos: Array.from(workspaceMap.values()),
      });
    } catch (err) {
      return handleRPCError(c, err);
    }
  });
}
