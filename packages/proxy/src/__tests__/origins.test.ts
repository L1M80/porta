import type { IncomingHttpHeaders } from "node:http";
import { hostname } from "node:os";
import { describe, expect, it } from "vitest";
import {
  getAllowedHosts,
  getAllowedOrigins,
  isAllowedHost,
  isAllowedPage,
} from "../origins.js";

describe("getAllowedOrigins", () => {
  it("knows the web app of this machine and no other program", () => {
    const origins = getAllowedOrigins({});
    expect(origins).toContain("http://localhost:3070");
    expect(origins).toContain("http://127.0.0.1:3070");
    expect(origins).not.toContain("http://localhost:5173");
    expect(origins).not.toContain("http://localhost");
  });

  it("follows the web app to another port", () => {
    const origins = getAllowedOrigins({ PORTA_WEB_PORT: "80" });
    expect(origins).toContain("http://localhost");
    expect(origins).not.toContain("http://localhost:3070");
  });

  it("knows it under the address that Porta listens on", () => {
    expect(getAllowedOrigins({ PORTA_HOST: " 172.20.1.2 " })).toContain(
      "http://172.20.1.2:3070",
    );
    expect(getAllowedOrigins({ PORTA_HOST: "fd7a:115c:a1e0::1" })).toContain(
      "http://[fd7a:115c:a1e0::1]:3070",
    );
  });

  it("adds what the user has set up", () => {
    const origins = getAllowedOrigins({
      PORTA_CORS_ORIGINS:
        " https://porta.example/ , https://intranet.example, oops",
    });
    expect(origins).toContain("https://porta.example");
    expect(origins).toContain("https://intranet.example");
    expect(origins).not.toContain("oops");
  });

  it("lets in no sandboxed frame because of an entry without an origin", () => {
    const origins = getAllowedOrigins({
      PORTA_CORS_ORIGINS: "localhost:3070, chrome-extension://abc, null",
    });
    expect(origins).not.toContain("null");
    expect(origins).toContain("chrome-extension://abc");
  });

  it("lets in a page from the disk, which has no host", () => {
    const origins = getAllowedOrigins({ PORTA_CORS_ORIGINS: "file://" });
    expect(origins).toContain("file://");
  });

  it("returns nothing that a header cannot hold", () => {
    const origins = getAllowedOrigins({
      PORTA_CORS_ORIGINS:
        "home.lan:8123 – tablet\nhome.lan:9000, https://é.lan",
    });
    for (const origin of origins) expect(origin).toMatch(/^[ -~]+$/);
  });
});

describe("isAllowedPage", () => {
  /** A request that reaches Porta through the server of the web app. */
  const through = (
    origin: string,
    asked: string,
    more: IncomingHttpHeaders = {},
  ): IncomingHttpHeaders => ({
    host: "127.0.0.1:3170",
    "x-forwarded-host": asked,
    origin,
    ...more,
  });
  const isAllowed = (
    headers: IncomingHttpHeaders,
    env: NodeJS.ProcessEnv = {},
  ) => isAllowedPage(headers, getAllowedOrigins(env), getAllowedHosts(env));

  it("lets in programs and the pages on the list", () => {
    expect(isAllowed({ host: "127.0.0.1:3170" })).toBe(true);
    const page = { host: "127.0.0.1:3170", origin: "https://porta.example" };
    expect(isAllowed(page)).toBe(false);
    const env = { PORTA_CORS_ORIGINS: "https://porta.example" };
    expect(isAllowed(page, env)).toBe(true);
  });

  it.each([
    ["on another port", "http://localhost:4000", "localhost:4000"],
    ["in the network", "http://192.168.1.23:3070", "192.168.1.23:3070"],
    ["over IPv6", "http://[fd7a::1]:3070", "[fd7a::1]:3070"],
    ["on the port of the scheme", "http://192.168.1.23", "192.168.1.23:80"],
    ["behind a tunnel", "https://porta.example", "porta.example"],
    ["behind two servers", "https://porta.example", "porta.example, web:3070"],
  ])("lets in the web app %s", (_where, origin, asked) => {
    expect(isAllowed(through(origin, asked))).toBe(true);
    // Without another server in between, too.
    const [host] = asked.split(",");
    expect(isAllowed({ origin, host })).toBe(true);
  });

  it("believes the browser when a server hides the address", () => {
    const page = through("https://porta.example", "127.0.0.1:3070");
    expect(isAllowed(page)).toBe(false);
    expect(isAllowed({ ...page, "sec-fetch-site": "same-origin" })).toBe(true);
    expect(isAllowed({ ...page, "sec-fetch-site": "same-site" })).toBe(false);
  });

  it.each([
    ["another website", "https://evil.example", "localhost:3070"],
    ["another port of this machine", "http://localhost:8000", "localhost:3070"],
    ["a web server on this machine", "http://localhost", "localhost:3070"],
    ["another device", "http://192.168.1.50:3070", "192.168.1.23:3070"],
    ["a file or a sandboxed frame", "null", "localhost:3070"],
  ])("keeps out %s", (_who, origin, asked) => {
    const headers = through(origin, asked);
    expect(isAllowed(headers, { PORTA_HOST: "192.168.1.23" })).toBe(false);
    expect(isAllowed({ origin, host: "localhost:3170" })).toBe(false);
  });

  it.each(["evil.example", "evil.lan", "evil"])(
    "keeps out a website that points its name %s at this machine",
    (name) => {
      const page = through(`http://${name}:3070`, `${name}:3070`, {
        "sec-fetch-site": "same-origin",
      });
      expect(isAllowed(page)).toBe(false);
      // The user can say that the name is their own.
      expect(isAllowed(page, { PORTA_ALLOWED_HOSTS: name })).toBe(true);
      expect(isAllowed(page, { PORTA_ALLOWED_HOSTS: "*" })).toBe(true);
      // Entries that do not name an address over plain HTTP do not say that.
      for (const entry of [`https://${name}`, "localhost:3070"])
        expect(isAllowed(page, { PORTA_CORS_ORIGINS: entry })).toBe(false);
    },
  );
});

describe("isAllowedHost", () => {
  const answersTo = (
    host: string,
    env: NodeJS.ProcessEnv = {},
    isLocalOnly = false,
  ) =>
    isAllowedHost(
      host,
      3170,
      getAllowedOrigins(env),
      getAllowedHosts(env),
      isLocalOnly,
    );

  it.each([
    "127.0.0.1:3170",
    "192.168.1.20:3170",
    "[::1]:3170",
    "localhost:3170",
    "porta.localhost:3170",
  ])("answers to %s, which leads nobody else here", (host) => {
    expect(answersTo(host)).toBe(true);
    expect(answersTo(host, {}, true)).toBe(true);
  });

  it.each([
    "desktop:3170",
    `${hostname().split(".")[0]}.local:3170`,
    "porta.default.svc.cluster.local:3170",
    "desktop.tail1234.ts.net:3170",
  ])("answers to %s if other devices can reach Porta", (host) => {
    expect(answersTo(host)).toBe(true);
    // Whoever runs a foreign network could choose the name just as well.
    expect(answersTo(host, {}, true)).toBe(false);
    const [name] = host.split(":");
    expect(answersTo(host, { PORTA_ALLOWED_HOSTS: name }, true)).toBe(true);
  });

  it("answers to every name behind a tunnel or another server", () => {
    expect(answersTo("porta.example.com", {}, true)).toBe(true);
    expect(answersTo("porta.example.com:8443", {}, true)).toBe(true);
  });

  it("does not answer to a website that points its name at this machine", () => {
    expect(answersTo("evil.example:3170")).toBe(false);
    expect(answersTo("EVIL.example.:3170")).toBe(false);
    expect(answersTo("localhost.evil.example:3170")).toBe(false);
    expect(answersTo("evil example:3170")).toBe(false);
  });

  it("does not answer to a name that another device can take", () => {
    const host = "evil.local:3170";
    expect(answersTo(host)).toBe(false);
    expect(answersTo(host, { PORTA_ALLOWED_HOSTS: "evil.local" })).toBe(true);
  });

  it("answers to a public name that the user has set up", () => {
    const host = "desktop.example.com:3170";
    expect(answersTo(host)).toBe(false);
    expect(
      answersTo(host, {
        PORTA_CORS_ORIGINS: "http://desktop.example.com:3070",
      }),
    ).toBe(true);
    expect(
      answersTo(host, { PORTA_CORS_ORIGINS: "https://desktop.example.com" }),
    ).toBe(false);
    const names = " Desktop.example.com , other.example.com";
    expect(answersTo(host, { PORTA_ALLOWED_HOSTS: names })).toBe(true);
    expect(answersTo(host, { PORTA_ALLOWED_HOSTS: "*" })).toBe(true);
    expect(answersTo(host, { PORTA_ALLOWED_HOSTS: "all" })).toBe(true);
  });
});
