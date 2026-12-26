import { CONTRACT_VERSION } from "../contract";
import type { RespondToConversationApproval, TranscriptPage } from "../contract";

const API_BASE = import.meta.env.VITE_API_BASE ?? "";

export const apiUrl = (path: string): string => `${API_BASE}${path}`;

export class HttpError extends Error {
  readonly status: number;
  /** The explanation the server sent. */
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(`API ${status}: ${detail}`);
    this.status = status;
    this.detail = detail;
  }
}

/** This app cannot read what the server sends. The message says what to do. */
export class ContractMismatchError extends Error {
  /** Servers from before the contract do not report a version. */
  constructor(serverVersion = 0) {
    super(
      serverVersion < CONTRACT_VERSION
        ? "Your Porta server is older than this app. Update the server, then reload this page."
        : "This app is older than your Porta server. Update the app, then reload this page.",
    );
  }
}

/** The server is up to date, but shows no conversations with Antigravity. */
export class AntigravityOffError extends Error {
  constructor() {
    super(
      "Antigravity is off on your Porta server. To use it, add antigravity to PORTA_AGENTS in the .env file of Porta there, and restart it.",
    );
  }
}

export function webSocketUrl(path: string): string {
  const origin = API_BASE || window.location.origin;
  return `${origin.replace(/^http/, "ws")}${path}`;
}

function previewBody(text: string): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= 120) return singleLine;
  return `${singleLine.slice(0, 117)}...`;
}

function getTargetAppHeader(): string | undefined {
  try {
    const raw = localStorage.getItem("porta:settings");
    if (!raw) return undefined;
    const settings = JSON.parse(raw);
    if (settings.targetApp && settings.targetApp !== "all") {
      return settings.targetApp;
    }
  } catch {
    // Ignore error
  }
  return undefined;
}

/** What a server says that does not know the path. Its own errors are JSON. */
const UNKNOWN_PATH = "404 Not Found";

/** Rejects with a `ContractMismatchError` when the server is too old for it. */
export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const targetApp = getTargetAppHeader();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(targetApp ? { "x-porta-target-app": targetApp } : {}),
    ...((options.headers as Record<string, string>) ?? {}),
  };

  const res = await fetch(apiUrl(path), {
    cache: "no-store",
    ...options,
    headers,
  });

  if (!res.ok) {
    const body = await res.text();
    if (res.status === 404 && body === UNKNOWN_PATH) {
      throw new ContractMismatchError();
    }
    let msg: string;
    try {
      msg = JSON.parse(body).error ?? body;
    } catch {
      // The source of an error page would explain nothing.
      msg = body.trimStart().startsWith("<")
        ? `${res.status} ${res.statusText}`.trim()
        : body;
    }
    // The server of the web app says nothing more when Porta does not answer it.
    throw new HttpError(res.status, msg || "Porta cannot be reached.");
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("json")) {
    const body = previewBody(await res.text());
    throw new Error(
      `API returned non-JSON for ${path}: ${body || "<empty response>"}`,
    );
  }

  return res.json();
}

export const api = {
  health: () => request<import("../types").HealthResponse>("/api/health"),

  conversations: () =>
    request<import("../types").ConversationsResponse>("/api/conversations"),

  /**
   * Rejects with a `ContractMismatchError` when the versions do not match, and
   * with an `AntigravityOffError` when only the other agents are on.
   */
  getItems: async (
    cascadeId: string,
    offset?: number,
    limit?: number,
    tail?: number,
  ): Promise<TranscriptPage> => {
    const params = new URLSearchParams();
    if (offset !== undefined) params.set("offset", String(offset));
    if (limit !== undefined) params.set("limit", String(limit));
    if (tail !== undefined) params.set("tail", String(tail));

    let page: TranscriptPage;
    try {
      page = await request<TranscriptPage>(
        `/api/conversations/${cascadeId}/items?${params}`,
      );
    } catch (err) {
      if (!(err instanceof ContractMismatchError)) throw err;
      // A server that leaves out Antigravity does not know the path either.
      const { contractVersion } = await api.health();
      throw contractVersion === CONTRACT_VERSION
        ? new AntigravityOffError()
        : new ContractMismatchError(contractVersion);
    }
    if (page.contractVersion !== CONTRACT_VERSION) {
      throw new ContractMismatchError(page.contractVersion);
    }
    return page;
  },

  getWorkspaces: () =>
    request<{
      workspaceInfos?: { workspaceUri: string; gitRootUri?: string }[];
    }>("/api/workspaces"),

  startConversation: (workspaceUri?: string, fileAccessGranted = false) =>
    request<{ cascadeId: string }>("/api/conversations", {
      method: "POST",
      body: JSON.stringify({
        ...(workspaceUri ? { workspaceFolderAbsoluteUri: workspaceUri } : {}),
        fileAccessGranted,
      }),
    }),

  sendMessage: (
    cascadeId: string,
    items: unknown[],
    clientMessageId?: string,
    model?: string,
    media?: Array<{ mimeType: string; inlineData: string }>,
    plannerType?: string,
    fileAccessGranted = false,
  ) =>
    request(`/api/conversations/${cascadeId}/messages`, {
      method: "POST",
      body: JSON.stringify({
        items,
        clientMessageId,
        model,
        media,
        plannerType,
        fileAccessGranted,
      }),
    }),

  stop: (cascadeId: string) =>
    request(`/api/conversations/${cascadeId}/stop`, { method: "POST" }),

  respondToApproval: (cascadeId: string, body: RespondToConversationApproval) =>
    request(`/api/conversations/${cascadeId}/approvals`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  revert: (cascadeId: string, stepIndex: number, model?: string) =>
    request(`/api/conversations/${cascadeId}/revert`, {
      method: "POST",
      body: JSON.stringify({ stepIndex, model }),
    }),

  deleteConversation: (cascadeId: string) =>
    request(`/api/conversations/${cascadeId}`, { method: "DELETE" }),

  models: () =>
    request<{
      clientModelConfigs: Array<{
        label: string;
        modelOrAlias: { model: string };
        supportsImages: boolean;
        isRecommended: boolean;
        quotaInfo?: { remainingFraction: number };
      }>;
      defaultOverrideModelConfig?: { modelOrAlias: { model: string } };
    }>("/api/models"),

  rpc: (method: string, body: Record<string, unknown> = {}) =>
    request(`/api/rpc/${method}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  search: (query: string) =>
    request<{
      query: string;
      results: {
        id: string;
        title: string;
        snippets: string[];
        matchCount: number;
      }[];
      totalConversations: number;
      elapsedMs: number;
    }>(`/api/search?q=${encodeURIComponent(query)}`),
};
