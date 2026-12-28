import type { Plugin, PreviewServer, ViteDevServer } from "vite";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { ACCESS_COOKIE, knowsToken } from "../proxy/src/access.ts";

/**
 * Cookie-based access gate for the server of the web app, in development
 * ("vite") as well as for the built app ("vite preview").
 *
 * When enabled, EVERY request (page, /api, and WebSocket upgrades) must present a
 * valid access token — otherwise it is rejected. The one exception is another
 * machine that offers its agents: it presents a token of its own, which the proxy
 * checks before anything else. The gate is the first line of defence
 * for a Porta instance exposed to the public internet via a tunnel. It is designed
 * to compose with Cloudflare Access (edge auth); it is not a replacement for it.
 * The proxy asks for the same token, because it has a port of its own.
 *
 * Flow for the legitimate user (once):
 *   1. Visit https://<host>/?access_token=<TOKEN>
 *   2. The gate validates it, sets an HttpOnly cookie, and redirects to a clean URL.
 *   3. The cookie authenticates all later requests, including WebSockets (browsers
 *      send cookies on same-origin WS handshakes, but NOT Basic-Auth headers — which
 *      is why this uses a cookie rather than HTTP Basic Auth).
 *
 * Fail-closed: if `enabled` is true but no token is configured, everything is denied.
 */

/** `CONNECT_PATH` of the proxy, which refuses a machine without a valid token. */
const MACHINE_PATH = "/api/environments/connect";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year
/** An IP address, a single word, or an ending that no public website has. */
const PRIVATE_HOST =
  /^(\d+(\.\d+){3}|\[.+\]|[^.:]+|.+\.(local|internal|lan|home\.arpa|ts\.net))(:\d+)?$/i;

/**
 * Whether the browser asks this server itself, without a tunnel in between. It
 * speaks plain HTTP, and over that a browser does not keep a `Secure` cookie.
 */
function isDirect({ headers }: IncomingMessage): boolean {
  return !headers["x-forwarded-proto"] && PRIVATE_HOST.test(headers.host ?? "");
}

export function accessGate(opts: { enabled: boolean; token: string }): Plugin {
  const gate = {
    name: "porta-access-gate",
    configureServer(server: ViteDevServer | PreviewServer) {
      if (!opts.enabled) return; // local dev with no gate configured

      // --- HTTP (page + /api) ---
      server.middlewares.use((req, res, next) => {
        if (!opts.token) {
          res.statusCode = 503;
          res.end(
            "Access control is enabled (PORTA_REQUIRE_AUTH) but PORTA_ACCESS_TOKEN is not set.",
          );
          return;
        }

        if (knowsToken(opts.token, { headers: req.headers })) return next();

        // Bootstrap: a valid ?access_token= sets the cookie and redirects to a clean URL.
        if (knowsToken(opts.token, { url: req.url })) {
          const path = (req.url ?? "/").split("?")[0] || "/";
          const secure = isDirect(req) ? "" : " Secure;";
          res.statusCode = 302;
          res.setHeader(
            "Set-Cookie",
            `${ACCESS_COOKIE}=${encodeURIComponent(opts.token)}; Path=/; HttpOnly;${secure} SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`,
          );
          res.setHeader("Location", path);
          res.end();
          return;
        }

        res.statusCode = 401;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(
          "<!doctype html><meta charset=utf-8><title>Unauthorized</title>" +
            "<body style='font-family:system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem'>" +
            "<h1>401 — Access restricted</h1>" +
            "<p>This endpoint is private. Append <code>?access_token=YOUR_TOKEN</code> to the URL once to sign in.</p>",
        );
      });

      // --- WebSocket upgrades (/api streaming, Vite HMR) ---
      // EventEmitter listeners cannot stop propagation. Guard emit itself so an
      // unauthorized upgrade is rejected before Vite or its proxy sees the request.
      const httpServer = server.httpServer;
      if (httpServer) {
        const originalEmit = httpServer.emit;
        const guardedEmit = function (
          this: typeof httpServer,
          eventName: string | symbol,
          ...args: unknown[]
        ) {
          if (eventName === "upgrade") {
            const req = args[0] as IncomingMessage;
            const socket = args[1] as Duplex;
            const isMachine =
              opts.token !== "" && req.url?.split("?", 1)[0] === MACHINE_PATH;
            if (!isMachine && !knowsToken(opts.token, req)) {
              socket.write(
                "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n",
              );
              socket.destroy();
              return true;
            }
          }

          return Reflect.apply(originalEmit, this, [eventName, ...args]);
        } as typeof httpServer.emit;

        httpServer.emit = guardedEmit;
        httpServer.once("close", () => {
          if (httpServer.emit === guardedEmit) {
            httpServer.emit = originalEmit;
          }
        });
      }
    },
  };
  return { ...gate, configurePreviewServer: gate.configureServer };
}
