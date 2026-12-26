/**
 * Puts the parts of a Porta server together.
 *
 * Everything runs in one process behind one port: the agents of this machine,
 * the links to other machines, the shared threads, and the older endpoints for
 * one-to-one conversations with Antigravity.
 */

import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { AgentAdapter } from "./adapters/types.js";
import type { EnvironmentInfo } from "./contract/index.js";
import { CONTRACT_VERSION } from "./contract/version.js";
import {
  EnvironmentDirectory,
  EnvironmentStore,
  LinkServer,
} from "./environments/index.js";
import { isLoopbackHost } from "./exposure.js";
import { ThreadHub } from "./hub/thread-hub.js";
import { isAllowedHost, isAllowedPage } from "./origins.js";
import { registerConversationRoutes } from "./routes/conversations.js";
import { environmentRoutes } from "./routes/environments.js";
import { registerFileRoutes } from "./routes/files.js";
import { guardAccess, guardChanges, guardHost } from "./routes/guard.js";
import { registerModelRoutes } from "./routes/models.js";
import { registerRpcPassthroughRoutes } from "./routes/rpcPassthrough.js";
import { registerSearchRoutes } from "./routes/search.js";
import { sessionRoutes } from "./routes/sessions.js";
import { threadRoutes } from "./routes/threads.js";
import { registerWorkspaceRoutes } from "./routes/workspaces.js";
import { discovery, extractTargetAppDataDir } from "./routing.js";
import { createThreadSocket } from "./thread-socket.js";
import { handleUpgrades, refuseOtherPages, refuseUnknown } from "./upgrade.js";
import { withTimeout } from "./with-timeout.js";
import { createConversationSocket } from "./ws.js";

/** How long the agents get to finish what they write when Porta stops. */
const CLOSE_MS = 4_000;

export interface PortaServerOptions {
  host: string;
  /** 0 picks a free port. */
  port: number;
  /** Where threads and known machines are stored. */
  dataFolder: string;
  /** What to call this machine. */
  name: string;
  /** The agents on this machine. The server closes them. */
  adapters: AgentAdapter[];
  /** The ones that somebody could switch on. */
  agentsOff?: EnvironmentInfo["agentsOff"];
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
  close(): Promise<void>;
}

export function createPortaServer(options: PortaServerOptions): PortaServer {
  const { host, port, dataFolder, name, adapters } = options;
  const { agentsOff, allowedOrigins, allowedHosts, accessToken } = options;
  const isOwnHost = (asked: string) =>
    isAllowedHost(
      asked,
      listeningPort(),
      allowedOrigins,
      allowedHosts,
      isLoopbackHost(host),
    );
  const isOwnPage = (headers: IncomingHttpHeaders) =>
    isAllowedPage(headers, allowedOrigins, allowedHosts);
  /** Without it, its one-to-one conversations are not for Porta either. */
  const hasAntigravity = adapters.some(({ id }) => id === "antigravity");
  const environments = new EnvironmentStore(dataFolder);
  const links = new LinkServer(environments);
  const agents = new EnvironmentDirectory({
    name,
    adapters,
    agentsOff,
    store: environments,
    links,
  });
  const hub = new ThreadHub({ dataFolder, agents });
  const threadSocket = createThreadSocket(hub);

  const app = new Hono();
  app.use(
    "*",
    cors({ origin: allowedOrigins }),
    guardHost(isOwnHost),
    guardAccess(accessToken),
    guardChanges(isOwnPage),
  );

  app.get("/api/health", async (c) => {
    const instances = hasAntigravity
      ? await discovery.getInstances(false, extractTargetAppDataDir(c))
      : [];
    return c.json({
      status: "ok",
      contractVersion: CONTRACT_VERSION,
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

  if (hasAntigravity) {
    registerConversationRoutes(app);
    registerModelRoutes(app);
    registerWorkspaceRoutes(app);
    registerSearchRoutes(app);
    registerRpcPassthroughRoutes(app);
  }
  registerFileRoutes(app);
  app.route("/api/threads", threadRoutes(hub));
  app.route("/api/sessions", sessionRoutes(agents, hub));
  app.route("/api/environments", environmentRoutes(agents, environments, hub));

  const server = createAdaptorServer({ fetch: app.fetch, port }) as Server;
  handleUpgrades(server, [
    links.handleUpgrade, // Each machine has a token of its own.
    ...(accessToken === undefined ? [] : [refuseUnknown(accessToken)]),
    refuseOtherPages(isOwnPage),
    threadSocket.handleUpgrade,
    ...(hasAntigravity ? [createConversationSocket()] : []),
  ]);
  const listeningPort = () => (server.address() as AddressInfo).port;

  return {
    async listen() {
      await hub.start();
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, resolve);
      });
      return listeningPort();
    },

    async close() {
      server.close();
      threadSocket.close();
      hub.stop();
      // An agent that hangs must not keep Porta from stopping.
      await withTimeout(agents.close(), CLOSE_MS).catch(() => {});
      server.closeAllConnections();
    },
  };
}
