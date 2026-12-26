/** Puts the parts of a Porta server together. */

import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { isLoopbackHost } from "./exposure.js";
import { isAllowedHost, isAllowedPage } from "./origins.js";
import { registerConversationRoutes } from "./routes/conversations.js";
import { registerFileRoutes } from "./routes/files.js";
import { guardAccess, guardChanges, guardHost } from "./routes/guard.js";
import { registerModelRoutes } from "./routes/models.js";
import { registerRpcPassthroughRoutes } from "./routes/rpcPassthrough.js";
import { registerSearchRoutes } from "./routes/search.js";
import { registerWorkspaceRoutes } from "./routes/workspaces.js";
import { discovery, extractTargetAppDataDir } from "./routing.js";
import { handleUpgrades, refuseOtherPages, refuseUnknown } from "./upgrade.js";
import { createConversationSocket } from "./ws.js";

export interface PortaServerOptions {
  host: string;
  /** 0 picks a free port. */
  port: number;
  /** The pages that may use Porta from another address. */
  allowedOrigins: string[];
  /** Names under which clients reach Porta. */
  allowedHosts: string[];
  /** What everybody has to show. Nobody can show an empty one. */
  accessToken: string | undefined;
}

export interface PortaServer {
  /** Resolves with the port once clients can connect. */
  listen(): Promise<number>;
  close(): void;
}

export function createPortaServer(options: PortaServerOptions): PortaServer {
  const { host, port, allowedOrigins, allowedHosts, accessToken } = options;
  const isOwnHost = (name: string) =>
    isAllowedHost(
      name,
      listeningPort(),
      allowedOrigins,
      allowedHosts,
      isLoopbackHost(host),
    );
  const isOwnPage = (headers: IncomingHttpHeaders) =>
    isAllowedPage(headers, allowedOrigins, allowedHosts);

  const app = new Hono();
  app.use(
    "*",
    cors({ origin: allowedOrigins }),
    guardHost(isOwnHost),
    guardAccess(accessToken),
    guardChanges(isOwnPage),
  );

  app.get("/api/health", async (c) => {
    const instances = await discovery.getInstances(
      false,
      extractTargetAppDataDir(c),
    );
    return c.json({
      status: "ok",
      proxy: { port: listeningPort(), uptime: process.uptime() },
      languageServers: instances.map((i) => ({
        pid: i.pid,
        httpsPort: i.httpsPort,
        workspaceId: i.workspaceId,
        appDataDir: i.appDataDir,
        source: i.source,
      })),
    });
  });

  registerConversationRoutes(app);
  registerModelRoutes(app);
  registerWorkspaceRoutes(app);
  registerFileRoutes(app);
  registerSearchRoutes(app);
  registerRpcPassthroughRoutes(app);

  const server = createAdaptorServer({ fetch: app.fetch, port }) as Server;
  handleUpgrades(server, [
    ...(accessToken === undefined ? [] : [refuseUnknown(accessToken)]),
    refuseOtherPages(isOwnPage),
    createConversationSocket(),
  ]);
  const listeningPort = () => (server.address() as AddressInfo).port;

  return {
    async listen() {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, resolve);
      });
      return listeningPort();
    },

    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
