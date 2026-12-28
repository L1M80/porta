import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { CONTRACT_VERSION } from "../../src/contract";
import type {
  RespondToConversationApproval,
  SubscribeRequest,
  TranscriptItem,
  TranscriptPage,
} from "../../src/contract";

interface ConversationState {
  id: string;
  createdTime: string;
  lastModifiedTime: string;
  summary: string;
  status: string;
  workspaceUri: string;
  items: TranscriptItem[];
}

/** Browsers subscribe for it. Nobody has the other half. */
const PUSH_KEY = `B${"-_".repeat(42)}wA`;

function nowIso() {
  return new Date().toISOString();
}

async function readJson<T = Record<string, unknown>>(
  req: IncomingMessage,
): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as T;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}

export class MockApiServer {
  /** The answers to requests that the app has sent. */
  answers: RespondToConversationApproval[] = [];
  /** The browsers that want notifications, each time they say so. */
  subscribers: SubscribeRequest[] = [];
  /** False makes this a server from before the contract. */
  servesItems = true;
  private readonly server;
  private readonly host = "127.0.0.1";
  private readonly workspaceUri = "file:///tmp/porta";
  private readonly workspaceName = "porta";
  private readonly port: number;
  private conversations = new Map<string, ConversationState>();
  private nextConversationNumber = 1;

  constructor(port: number) {
    this.port = port;
    this.server = createServer(this.handleRequest);
  }

  async start() {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.port, this.host, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
  }

  async stop() {
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  reset() {
    this.answers = [];
    this.subscribers = [];
    this.servesItems = true;
    this.conversations.clear();
    this.nextConversationNumber = 1;
  }

  createConversation(
    id: string,
    {
      summary = "New Chat",
      status = "CASCADE_RUN_STATUS_IDLE",
      items = [],
    }: {
      summary?: string;
      status?: string;
      items?: TranscriptItem[];
    } = {},
  ) {
    const createdTime = nowIso();
    this.conversations.set(id, {
      id,
      createdTime,
      lastModifiedTime: createdTime,
      summary,
      status,
      workspaceUri: this.workspaceUri,
      items,
    });
  }

  setConversationStatus(id: string, status: string) {
    const conversation = this.conversations.get(id);
    if (!conversation) {
      throw new Error(`Conversation not found: ${id}`);
    }

    conversation.status = status;
    conversation.lastModifiedTime = nowIso();
  }

  setConversationItems(id: string, items: TranscriptItem[]) {
    const conversation = this.conversations.get(id);
    if (!conversation) {
      throw new Error(`Conversation not found: ${id}`);
    }

    conversation.items = items;
    conversation.lastModifiedTime = nowIso();
  }

  private conversationSummary(conversation: ConversationState) {
    return {
      summary: conversation.summary,
      stepCount: conversation.items.length,
      lastModifiedTime: conversation.lastModifiedTime,
      trajectoryId: conversation.id,
      status: conversation.status,
      createdTime: conversation.createdTime,
      workspaces: [
        {
          workspaceFolderAbsoluteUri: conversation.workspaceUri,
          repository: {
            computedName: `local/${this.workspaceName}`,
          },
        },
      ],
    };
  }

  private handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", `http://${this.host}:${this.port}`);
    const pathname = url.pathname;

    try {
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          status: "ok",
          proxy: { port: this.port, uptime: 1 },
          languageServers: [
            {
              pid: 1,
              httpsPort: 1,
              workspaceId: "mock-workspace",
              source: "mock",
            },
          ],
        });
        return;
      }

      if (method === "GET" && pathname === "/api/workspaces") {
        sendJson(res, 200, {
          workspaceInfos: [
            {
              workspaceUri: this.workspaceUri,
              gitRootUri: this.workspaceUri,
            },
          ],
        });
        return;
      }

      if (method === "GET" && pathname === "/api/models") {
        sendJson(res, 200, {
          clientModelConfigs: [
            {
              label: "Mock Default",
              modelOrAlias: { model: "mock-default" },
              supportsImages: true,
              isRecommended: true,
            },
          ],
          defaultOverrideModelConfig: {
            modelOrAlias: { model: "mock-default" },
          },
        });
        return;
      }

      if (method === "GET" && pathname === "/api/push") {
        sendJson(res, 200, { publicKey: PUSH_KEY });
        return;
      }

      if (method === "POST" && pathname === "/api/push/unsubscribe") {
        const { endpoint } = await readJson<{ endpoint: string }>(req);
        this.subscribers = this.subscribers.filter(
          (one) => one.endpoint !== endpoint,
        );
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/push/subscribe") {
        this.subscribers.push(await readJson<SubscribeRequest>(req));
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "GET" && pathname === "/api/conversations") {
        const trajectorySummaries = Object.fromEntries(
          Array.from(this.conversations.values()).map((conversation) => [
            conversation.id,
            this.conversationSummary(conversation),
          ]),
        );
        sendJson(res, 200, { trajectorySummaries });
        return;
      }

      if (method === "GET" && pathname === "/api/search") {
        sendJson(res, 200, {
          query: url.searchParams.get("q") ?? "",
          results: [],
          totalConversations: this.conversations.size,
          elapsedMs: 1,
        });
        return;
      }

      if (method === "POST" && pathname === "/api/conversations") {
        const body = await readJson(req);
        const workspaceUri =
          typeof body.workspaceFolderAbsoluteUri === "string"
            ? body.workspaceFolderAbsoluteUri
            : this.workspaceUri;
        const createdTime = nowIso();
        const conversation: ConversationState = {
          id: `conv-${this.nextConversationNumber++}`,
          createdTime,
          lastModifiedTime: createdTime,
          summary: "New Chat",
          status: "CASCADE_RUN_STATUS_IDLE",
          workspaceUri,
          items: [],
        };
        this.conversations.set(conversation.id, conversation);
        sendJson(res, 200, { cascadeId: conversation.id });
        return;
      }

      const itemsMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/items$/);
      if (method === "GET" && itemsMatch && !this.servesItems) {
        // A server that does not know the path answers in plain text.
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("404 Not Found");
        return;
      }
      if (method === "GET" && itemsMatch) {
        const conversation = this.conversations.get(itemsMatch[1]);
        if (!conversation) {
          sendJson(res, 404, { error: "Conversation not found" });
          return;
        }

        const allItems = conversation.items;
        const offsetParam = Number(url.searchParams.get("offset") ?? "0");
        const limitParam = url.searchParams.get("limit");
        const tailParam = url.searchParams.get("tail");

        let offset = Math.max(0, offsetParam);
        let items = allItems.slice(offset);

        if (tailParam) {
          const tail = Math.max(0, Number(tailParam));
          offset = Math.max(0, allItems.length - tail);
          items = allItems.slice(offset);
        } else if (limitParam) {
          const limit = Math.max(0, Number(limitParam));
          items = allItems.slice(offset, offset + limit);
        }

        const page: TranscriptPage = {
          contractVersion: CONTRACT_VERSION,
          offset,
          items,
          total: allItems.length,
        };
        sendJson(res, 200, page);
        return;
      }

      const messagesMatch = pathname.match(
        /^\/api\/conversations\/([^/]+)\/messages$/,
      );
      if (method === "POST" && messagesMatch) {
        const conversation = this.conversations.get(messagesMatch[1]);
        if (!conversation) {
          sendJson(res, 404, { error: "Conversation not found" });
          return;
        }

        const body = await readJson(req);
        const items = Array.isArray(body.items) ? body.items : [];
        const firstItem = items[0] as { text?: unknown } | undefined;
        const text =
          typeof firstItem?.text === "string" ? firstItem.text.trim() : "";
        const clientMessageId =
          typeof body.clientMessageId === "string" ? body.clientMessageId : "";

        conversation.summary = text || "New Chat";
        conversation.lastModifiedTime = nowIso();
        conversation.items = [
          { kind: "user_message", text, clientMessageId },
          {
            kind: "agent_message",
            text: `Mock response for: ${text}`,
            reasoning: "Inspecting mock conversation state.",
            reasoningDuration: "0.2s",
            plan: "Inspecting mock conversation state.",
          },
        ];

        await delay(50);
        sendJson(res, 200, {});
        return;
      }

      const approvalsMatch = pathname.match(
        /^\/api\/conversations\/([^/]+)\/approvals$/,
      );
      const asking = this.conversations.get(approvalsMatch?.[1] ?? "");
      if (method === "POST" && asking) {
        const answer = await readJson<RespondToConversationApproval>(req);
        const request = asking.items.find(
          (item) =>
            item.kind === "command" && item.approval?.id === answer.approvalId,
        );
        if (!request) {
          sendJson(res, 400, { error: "This request is not open any more." });
          return;
        }
        this.answers.push(answer);
        asking.items = asking.items.map((item) =>
          item === request
            ? { ...request, status: "done", exitCode: 0, approval: undefined }
            : item,
        );
        sendJson(res, 200, {});
        return;
      }

      const mutationMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/(stop|revert)$/);
      if (method === "POST" && mutationMatch) {
        sendJson(res, 200, {});
        return;
      }

      const deleteMatch = pathname.match(/^\/api\/conversations\/([^/]+)$/);
      if (method === "DELETE" && deleteMatch) {
        this.conversations.delete(deleteMatch[1]);
        sendJson(res, 200, {});
        return;
      }

      sendJson(res, 404, { error: `Unhandled route: ${method} ${pathname}` });
    } catch (error) {
      sendJson(res, 500, {
        error: error instanceof Error ? error.message : "Unknown mock error",
      });
    }
  };
}
