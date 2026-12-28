/**
 * Porta Proxy Server
 *
 * Hono HTTP server that provides a stable REST API over the
 * Antigravity Language Server's dynamic Connect RPC endpoint.
 */

import { getRequiredToken } from "./access.js";
import { stopStandaloneCore } from "./core-manager.js";
import {
  assertSupportedListenHost,
  formatListenAddress,
  isLoopbackHost,
  resolveProxyHost,
} from "./exposure.js";
import { getAllowedHosts, getAllowedOrigins } from "./origins.js";
import { discovery } from "./routing.js";
import { createPortaServer } from "./server.js";

const PORT = parseInt(process.env.PORTA_PORT ?? "3170", 10);
const HOST = resolveProxyHost();

assertSupportedListenHost(HOST, process.env);

const accessToken = getRequiredToken();
const listenAddress = formatListenAddress(HOST, PORT);

process.on("SIGTERM", () => {
  stopStandaloneCore();
  process.exit(0);
});

process.on("SIGINT", () => {
  stopStandaloneCore();
  process.exit(0);
});

console.log(`🚀 Porta proxy starting on ${listenAddress}`);

const server = createPortaServer({
  host: HOST,
  port: PORT,
  allowedOrigins: getAllowedOrigins(),
  allowedHosts: getAllowedHosts(),
  accessToken,
});

void discovery
  .getInstances()
  .then((instances) => {
    if (instances.length > 0) return;

    console.warn(
      `⚠️ No Antigravity Language Server instances discovered. Make sure Antigravity is running.`,
    );
  })
  .catch((err) => {
    console.warn(`⚠️ Initial discovery failed: ${(err as Error).message}`);
  });

await server.listen();
console.log(`✅ Porta proxy listening on ${listenAddress}`);

if (accessToken === "") {
  console.warn(
    "⚠️ Porta lets nobody in: PORTA_REQUIRE_AUTH is set, but PORTA_ACCESS_TOKEN is not.",
  );
} else if (
  accessToken === undefined &&
  !isLoopbackHost(HOST) &&
  process.env.PORTA_TAILSCALE !== "1"
) {
  console.warn(
    "⚠️ Every device in this network can use your agents. Set PORTA_REQUIRE_AUTH and PORTA_ACCESS_TOKEN to change that.",
  );
}
