/**
 * Lends the tools of one run to its agent, as an MCP server that ends with it.
 *
 * Every program on this machine can reach the port, and so can a website that
 * is open in a browser. Only the agent gets the token, a new one for each run.
 */

import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { knowsToken } from "../access.js";
import { anything, object, optional, parseJson, text } from "../parse.js";
import { oneLine } from "./text.js";
import { toRunError, type RunTools } from "./types.js";

/** What agents call the server. */
export const MCP_SERVER = "porta_board";
const HOST = "127.0.0.1";
/** Newest first. The few answers that Porta gives are the same in all. */
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const MAX_INPUT_BYTES = 1_000_000;
const MAX_ERROR_CHARS = 2_000;

interface Params {
  protocolVersion?: string;
  name?: string;
  arguments?: unknown;
  /** What the agent's program adds to a call of the model. */
  _meta?: unknown;
}

const parseMessage = object<{ id?: unknown; method: string; params?: Params }>({
  id: anything,
  method: text,
  params: optional(
    object<Params>({
      protocolVersion: optional(text),
      name: optional(text),
      arguments: anything,
      _meta: anything,
    }),
  ),
});

/** Tells the agent from its subagents, which get the same servers. */
type OwnCallCheck = (meta: unknown) => boolean | Promise<boolean>;

export class ToolServer {
  private readonly token = randomBytes(32).toString("base64url");
  private host = "";
  private readonly server = createServer(
    // Otherwise a call can meet a connection that is just being closed.
    { keepAliveTimeout: 0 },
    async (request, response) => {
      // What cannot be read is not a message, or nobody waits for an answer.
      const answer = await this.answer(request).catch(() => 400);
      if (typeof answer === "number")
        response.writeHead(answer, { Connection: "close" }).end();
      else
        response
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(answer));
    },
  );

  private constructor(
    private readonly tools: RunTools,
    private readonly isOwnCall: OwnCallCheck,
  ) {}

  static async start(
    tools: RunTools,
    isOwnCall: OwnCallCheck,
  ): Promise<ToolServer> {
    const lent = new ToolServer(tools, isOwnCall);
    await once(lent.server.listen(0, HOST), "listening");
    const { port } = lent.server.address() as AddressInfo;
    lent.host = `${HOST}:${port}`;
    return lent;
  }

  get url(): string {
    return `http://${this.host}/mcp`;
  }

  get headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.token}` };
  }

  /** Nobody can use the tools any more when this returns. */
  close(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  /** The message to send back, or just the status when there is none. */
  private async answer(request: IncomingMessage): Promise<object | number> {
    const { host, origin, authorization } = request.headers;
    // A website can give this address a name of its own, but has to show it.
    if (host !== this.host || (origin && origin !== `http://${host}`))
      return 403;
    if (!knowsToken(this.token, { headers: { authorization } })) return 401;
    // The others are for servers that have something to say by themselves.
    if (request.method !== "POST") return 405;
    const body = await readBody(request);
    if (body === undefined) return 413;
    const { id, method, params } = parseMessage(parseJson(body, ""), "");
    if (id === undefined) return 202;
    const result = await this.resultOf(method, params ?? {});
    // Newer clients begin with other methods, and go on with the known ones.
    const error = { code: -32601, message: "Method not found" };
    return { jsonrpc: "2.0", id, ...(result ? { result } : { error }) };
  }

  private async resultOf(
    method: string,
    params: Params,
  ): Promise<object | undefined> {
    switch (method) {
      case "initialize": {
        const wanted = params.protocolVersion ?? "";
        const [newest] = PROTOCOL_VERSIONS;
        return {
          protocolVersion: PROTOCOL_VERSIONS.includes(wanted) ? wanted : newest,
          capabilities: { tools: {} },
          serverInfo: { name: MCP_SERVER, version: "1" },
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: this.tools.definitions.map(({ readOnly, ...tool }) => ({
            ...tool,
            annotations: { readOnlyHint: readOnly },
          })),
        };
      case "tools/call":
        return this.call(params);
    }
  }

  private async call(params: Params): Promise<object> {
    const { name, arguments: input = {}, _meta } = params;
    const content = (text: string) => [{ type: "text", text }];
    try {
      const tool = this.tools.definitions.find((known) => known.name === name);
      if (!tool) throw new Error("There is no such tool.");
      if (!(await this.isOwnCall(_meta)))
        throw new Error("Only the main agent can use this, not a subagent.");
      // The run can have ended during the check.
      if (!this.server.listening) throw new Error("This turn is over.");
      return { content: content(await this.tools.call(tool.name, input)) };
    } catch (err) {
      const reason = oneLine(toRunError(err).message, MAX_ERROR_CHARS);
      return { content: content(reason), isError: true };
    }
  }
}

/** Undefined when it is too long. */
async function readBody(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let room = MAX_INPUT_BYTES;
  // Keeps the connection, so that the agent can learn what is wrong.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    room -= chunk.length;
    if (room < 0) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

/**
 * For the program that gets the address. A proxy cannot reach this machine, and
 * would see the token.
 */
export function withoutProxy(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Programs differ in which of the two they read first.
  const known = [env.NO_PROXY, env.no_proxy].filter(Boolean);
  // This one already means every address, but only on its own.
  const all = known.find((hosts) => hosts!.trim() === "*");
  const hosts = all ?? [...new Set(known), HOST].join(",");
  return { ...env, NO_PROXY: hosts, no_proxy: hosts };
}
