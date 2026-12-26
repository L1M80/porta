/** Starts the Porta server. */

import { hostname } from "node:os";
import { getRequiredToken } from "./access.js";
import { stopStandaloneCore } from "./core-manager.js";
import { findDataFolder } from "./data-folder.js";
import {
  assertSupportedListenHost,
  formatListenAddress,
  isLoopbackHost,
  resolveProxyHost,
} from "./exposure.js";
import { agentsOff, createLocalAgents } from "./local-agents.js";
import { getAllowedHosts, getAllowedOrigins } from "./origins.js";
import { createPortaServer } from "./server.js";

const { env } = process;
/** "tsx watch" passes on a signal that the terminal has sent already. */
const SAME_SIGNAL_MS = 500;

const stop = await serve();

let stoppingSince: number | undefined;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stoppingSince === undefined) {
      stoppingSince = Date.now();
      void stop().finally(() => exit(0));
    } else if (Date.now() - stoppingSince > SAME_SIGNAL_MS) {
      exit(1); // Asked twice: do not wait any longer.
    }
  });
}

/** Returns how to stop. */
async function serve(): Promise<() => Promise<void>> {
  const host = resolveProxyHost();
  const port = parseInt(env.PORTA_PORT ?? "3170", 10);
  assertSupportedListenHost(host, env);
  const accessToken = getRequiredToken(env);

  const address = formatListenAddress(host, port);
  console.log(`🚀 Porta server starting on ${address}`);
  const adapters = createLocalAgents(env);
  const server = createPortaServer({
    host,
    port,
    dataFolder: findDataFolder(env),
    name: hostname(),
    adapters,
    agentsOff: agentsOff(adapters),
    allowedOrigins: getAllowedOrigins(env),
    allowedHosts: getAllowedHosts(env),
    accessToken,
  });
  await server.listen();
  console.log(`✅ Porta server listening on ${address}`);
  if (accessToken === "") {
    console.warn(
      "⚠️  Porta lets nobody in: PORTA_REQUIRE_AUTH is set, but PORTA_ACCESS_TOKEN is not.",
    );
  } else if (
    accessToken === undefined &&
    !isLoopbackHost(host) &&
    env.PORTA_TAILSCALE !== "1"
  ) {
    console.warn(
      "⚠️  Every device in this network can use your agents. Set PORTA_REQUIRE_AUTH and PORTA_ACCESS_TOKEN to change that.",
    );
  }

  for (const adapter of adapters) {
    void adapter.status().then(
      ({ state, version = "", detail }) =>
        state === "ready"
          ? console.log(`   ${adapter.name} ${version}: ready`)
          : console.log(`   ${adapter.name}: not available. ${detail ?? ""}`),
      (err: Error) => console.warn(`   ${adapter.name}: ${err.message}`),
    );
  }
  return () => server.close();
}

function exit(code: number): never {
  stopStandaloneCore();
  process.exit(code);
}
