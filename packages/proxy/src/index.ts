/**
 * Starts Porta: as the server that people connect to, or, with the argument
 * "connect", as a machine that offers its agents to such a server.
 */

import { hostname } from "node:os";
import { getRequiredToken } from "./access.js";
import { stopStandaloneCore } from "./core-manager.js";
import { findDataFolder } from "./data-folder.js";
import { EnvironmentHost } from "./environments/index.js";
import {
  assertSupportedListenHost,
  formatListenAddress,
  isLoopbackHost,
  resolveProxyHost,
} from "./exposure.js";
import { createLocalAgents } from "./local-agents.js";
import { getAllowedHosts, getAllowedOrigins } from "./origins.js";
import { discovery } from "./routing.js";
import { createPortaServer } from "./server.js";

const { env, argv } = process;
/** "tsx watch" passes on a signal that the terminal has sent already. */
const SAME_SIGNAL_MS = 500;

/** Both return how to stop. */
const stop = argv[2] === "connect" ? offerAgents() : await serve();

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

async function serve(): Promise<() => Promise<void>> {
  const host = resolveProxyHost();
  const port = parseInt(env.PORTA_PORT ?? "3170", 10);
  assertSupportedListenHost(host, env);
  const accessToken = getRequiredToken(env);

  const address = formatListenAddress(host, port);
  console.log(`🚀 Porta proxy starting on ${address}`);
  const adapters = createLocalAgents(env);
  const server = createPortaServer({
    host,
    port,
    dataFolder: findDataFolder(env),
    name: hostname(),
    adapters,
    allowedOrigins: getAllowedOrigins(env),
    allowedHosts: getAllowedHosts(env),
    accessToken,
  });
  await server.listen();
  console.log(`✅ Porta proxy listening on ${address}`);
  if (accessToken === "") {
    console.warn(
      "⚠️ Porta lets nobody in: PORTA_REQUIRE_AUTH is set, but PORTA_ACCESS_TOKEN is not.",
    );
  } else if (
    accessToken === undefined &&
    !isLoopbackHost(host) &&
    env.PORTA_TAILSCALE !== "1"
  ) {
    console.warn(
      "⚠️ Every device in this network can use your agents. Set PORTA_REQUIRE_AUTH and PORTA_ACCESS_TOKEN to change that.",
    );
  }

  for (const adapter of adapters) {
    if (adapter.id === "antigravity") {
      void lookForAntigravity();
      continue;
    }
    void adapter.status().then(
      ({ state, version, detail }) =>
        state === "ready"
          ? console.log(
              `   ${[adapter.name, version].filter(Boolean).join(" ")}: ready`,
            )
          : console.log(`   ${adapter.name}: not available. ${detail ?? ""}`),
      (err: Error) => console.warn(`   ${adapter.name}: ${err.message}`),
    );
  }
  return () => server.close();
}

async function lookForAntigravity(): Promise<void> {
  try {
    const instances = await discovery.getInstances();
    if (instances.length > 0) return;
    console.warn(
      "⚠️ No Antigravity Language Server instances discovered. Make sure Antigravity is running.",
    );
  } catch (err) {
    console.warn(`⚠️ Initial discovery failed: ${(err as Error).message}`);
  }
}

function offerAgents(): () => Promise<void> {
  const {
    PORTA_CONNECT_URL: url,
    PORTA_CONNECT_TOKEN: token,
    CF_ACCESS_CLIENT_ID: accessId,
    CF_ACCESS_CLIENT_SECRET: accessSecret,
  } = env;
  if (!url || !token) {
    throw new Error("Set both PORTA_CONNECT_URL and PORTA_CONNECT_TOKEN.");
  }
  const adapters = createLocalAgents(env);
  const machine = new EnvironmentHost({
    url,
    token,
    allowInsecure: env.PORTA_CONNECT_INSECURE === "1",
    adapters,
    headers:
      accessId && accessSecret
        ? {
            "CF-Access-Client-Id": accessId,
            "CF-Access-Client-Secret": accessSecret,
          }
        : undefined,
    onGiveUp: (message) => {
      console.error(`❌ ${message}`);
      void machine.close().finally(() => exit(1));
    },
  });
  // The rest of the address can contain an access token.
  console.log(
    `🔗 Porta offers the agents of this machine to ${new URL(url).host}`,
  );
  machine.start();
  return () => machine.close();
}

function exit(code: number): never {
  stopStandaloneCore();
  process.exit(code);
}
