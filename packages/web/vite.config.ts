import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { ClientRequest, IncomingMessage } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  defineConfig,
  loadEnv,
  type Plugin,
  type PreviewServer,
  type ProxyOptions,
  type ViteDevServer,
} from "vite";
import react from "@vitejs/plugin-react-swc";
import { VitePWA } from "vite-plugin-pwa";
import { getRequiredToken } from "../proxy/src/access.ts";
import { getAllowedOrigins } from "../proxy/src/origins.ts";
import { normalizeBasePath } from "./src/basePath.shared";
import { accessGate } from "./vite-access-gate";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

function toHttpOrigin(host: string, port: string) {
  const normalizedHost =
    host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${normalizedHost}:${port}`;
}

/** Porta has to know under which address the browser has opened the web app. */
const passOnHost: ProxyOptions["configure"] = (proxy) => {
  const passOn = (proxied: ClientRequest, { headers }: IncomingMessage) => {
    // A server in front of this one can have said it already.
    if (!headers["x-forwarded-host"] && headers.host)
      proxied.setHeader("X-Forwarded-Host", headers.host);
  };
  proxy.on("proxyReq", passOn);
  proxy.on("proxyReqWs", passOn);
};

/**
 * Always sends the whole page. The answer "304 Not Modified" has none of the
 * headers below, and the browser would go on with those of an earlier start.
 */
function freshPage(): Plugin {
  const configureServer = ({ middlewares }: ViteDevServer | PreviewServer) => {
    middlewares.use(({ headers }, _res, next) => {
      if (headers.accept?.includes("text/html")) delete headers["if-none-match"];
      next();
    });
  };
  return {
    name: "porta-fresh-page",
    configureServer,
    configurePreviewServer(server) {
      // Vite says so itself, but not to a plugin with this hook.
      const { root, build } = server.config;
      if (!existsSync(resolve(root, build.outDir)))
        throw new Error('The web app is not built yet. Run "pnpm build" first.');
      configureServer(server);
    },
  };
}

/**
 * What the service worker imports to show notifications. Browsers may take
 * such a file from a cache, so a new version has to have a new address.
 */
function pushWorker(): string {
  const name = "push-worker.js";
  const content = readFileSync(new URL(`public/${name}`, import.meta.url));
  const version = createHash("sha256").update(content).digest("hex");
  return `${name}?v=${version.slice(0, 8)}`;
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoRoot, "");
  const proxyHost = env.PORTA_HOST || process.env.PORTA_HOST || "127.0.0.1";
  const proxyPort = env.PORTA_PORT || process.env.PORTA_PORT || "3170";

  const rawBasePath = env.PORTA_BASE_PATH || process.env.PORTA_BASE_PATH || "/";
  const basePath = normalizeBasePath(rawBasePath);
  const allowedHostsRaw = env.PORTA_ALLOWED_HOSTS || process.env.PORTA_ALLOWED_HOSTS;
  const allowedHostsValue = allowedHostsRaw?.trim();
  const allowedHosts = allowedHostsValue === "true" || allowedHostsValue === "all" || allowedHostsValue === "*"
    ? true
    : (allowedHostsValue
      ? allowedHostsValue.split(",").map((host) => host.trim()).filter(Boolean)
      : undefined);

  // Access gate: when PORTA_REQUIRE_AUTH is set, every request (page, /api, WebSocket)
  // must carry a valid PORTA_ACCESS_TOKEN. Essential when the dev server is exposed
  // publicly via a tunnel. Fail-closed: enabled but no token => everything denied.
  const accessToken = getRequiredToken({
    PORTA_REQUIRE_AUTH: env.PORTA_REQUIRE_AUTH || process.env.PORTA_REQUIRE_AUTH,
    PORTA_ACCESS_TOKEN: env.PORTA_ACCESS_TOKEN || process.env.PORTA_ACCESS_TOKEN,
  });

  // Any other website could show Porta in an invisible frame on top of its own
  // buttons, and the user would click in Porta without knowing.
  const framedBy = ["'self'", ...getAllowedOrigins(env)]
    // The policy knows a page from the disk only by its scheme.
    .map((origin) => origin.replace(/^file:.*/i, "file:"))
    .join(" ");

  return {
    base: basePath,
    define: {
      "import.meta.env.PORTA_BASE_PATH": JSON.stringify(basePath),
    },
    plugins: [
      // Must be first so it gates requests before any other middleware.
      accessGate({ enabled: accessToken !== undefined, token: accessToken ?? "" }),
      freshPage(),
      react(),
      VitePWA({
        registerType: "autoUpdate",
        workbox: {
          // Only precache hashed static assets — NOT index.html.
          // index.html must always come from the network so deploys
          // take effect immediately. Hashed filenames (e.g. index-Ab12Cd.js)
          // guarantee the SW cache entry matches the code version.
          globPatterns: ["**/*.{js,css,ico,png,svg,woff2}"],
          importScripts: [pushWorker()],
          skipWaiting: true,
          clientsClaim: true,
          // Don't create a NavigationRoute — let navigation requests
          // hit the network (Cloudflare CDN) for a fresh index.html.
          navigateFallback: null,
        },
        manifest: false, // Use our existing public/manifest.json
        injectRegister: "script-defer",
        scope: basePath,
      }),
    ],
    envDir: repoRoot,
    server: {
      host: env.PORTA_HOST || process.env.PORTA_HOST || "127.0.0.1",
      port: Number(env.PORTA_WEB_PORT || process.env.PORTA_WEB_PORT || 3070),
      // A tunnel and its watchdog target one fixed origin port. Do not silently
      // move Vite to the next port if that origin is already occupied.
      strictPort: true,
      // Vite would let the pages on every other port of this machine read along.
      cors: false,
      headers: { "Content-Security-Policy": `frame-ancestors ${framedBy}` },
      ...(allowedHosts !== undefined ? { allowedHosts } : {}),
      proxy: {
        "/api": {
          target: toHttpOrigin(proxyHost, proxyPort),
          changeOrigin: true,
          ws: true,
          configure: passOnHost,
          headers: {
            ...(env.CF_ACCESS_CLIENT_ID ? { "CF-Access-Client-Id": env.CF_ACCESS_CLIENT_ID } : {}),
            ...(env.CF_ACCESS_CLIENT_SECRET ? { "CF-Access-Client-Secret": env.CF_ACCESS_CLIENT_SECRET } : {}),
          },
        },
      },
    },
    // `cors`, `headers` and `proxy` are the same as for `server`.
    preview: {
      host: env.PORTA_HOST || process.env.PORTA_HOST || "127.0.0.1",
      port: Number(env.PORTA_WEB_PORT || process.env.PORTA_WEB_PORT || 5173),
      strictPort: true,
      ...(allowedHosts !== undefined ? { allowedHosts } : {}),
    },
  };
});
