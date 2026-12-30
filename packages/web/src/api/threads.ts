/** REST calls for shared threads, agents and machines. */

import { accessOptions } from "../../../proxy/src/access-options.js";
import type {
  AddEnvironmentRequest,
  AddEnvironmentResponse,
  AgentModelsResponse,
  AgentRef,
  ApprovalResponse,
  Artifact,
  PinArtifactRequest,
  CreateThreadRequest,
  CreateThreadResponse,
  DiscussionRequest,
  EnvironmentsResponse,
  FolderListing,
  FolderProject,
  InviteRequest,
  MessagesPage,
  ParticipantResponse,
  PostMessageRequest,
  PostMessageResponse,
  RetryRunResponse,
  RunActivityResponse,
  SessionsResponse,
  StartTaskRequest,
  TaskRequest,
  WorkTask,
  ThreadResponse,
  ThreadsResponse,
  UpdateParticipantRequest,
} from "../contract";
import { apiUrl, request } from "./client";

const send = <T = unknown>(method: string, path: string, body: unknown = {}) =>
  request<T>(path, { method, body: JSON.stringify(body) });

const path = (threadId: string, rest = "") =>
  `/api/threads/${encodeURIComponent(threadId)}${rest}`;

export const projectsApi = {
  browse: (path: string) =>
    send<FolderListing>("POST", "/api/projects/browse", { path }),
  add: (path: string) => send<FolderProject>("POST", "/api/projects", { path }),
  remove: (id: string) =>
    request(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

export const threadsApi = {
  list: () => request<ThreadsResponse>("/api/threads"),
  search: (text: string) =>
    request<ThreadsResponse>(`/api/threads?q=${encodeURIComponent(text)}`),
  create: (body: CreateThreadRequest) =>
    send<CreateThreadResponse>("POST", "/api/threads", body),
  /** With the newest messages, or with everything since the place `from`. */
  get: (id: string, from?: number) =>
    request<ThreadResponse>(
      path(id, from === undefined ? "" : `?from=${from}&limit=500`),
    ),
  olderMessages: (id: string, before: number) =>
    request<MessagesPage>(path(id, `/messages?before=${before}`)),
  imageUrl: (id: string, imageId: string) =>
    apiUrl(path(id, `/images/${imageId}`)),
  rename: (id: string, title: string) => send("PATCH", path(id), { title }),
  remove: (id: string) => request(path(id), { method: "DELETE" }),

  post: (id: string, body: PostMessageRequest) =>
    send<PostMessageResponse>("POST", path(id, "/messages"), body),
  task: (id: string, body: TaskRequest) =>
    send<{ task?: WorkTask }>("POST", path(id, "/tasks"), body),
  startTask: (id: string, body: StartTaskRequest) =>
    send<PostMessageResponse>("POST", path(id, "/tasks/start"), body),
  pin: (id: string, body: PinArtifactRequest) =>
    send<{ artifact: Artifact }>("POST", path(id, "/artifacts"), body),
  artifact: (id: string, pinId: string) =>
    request<{ text: string }>(
      path(id, "/artifacts/" + encodeURIComponent(pinId)),
    ),
  unpin: (id: string, pinId: string) =>
    request(path(id, "/artifacts/" + encodeURIComponent(pinId)), {
      method: "DELETE",
    }),
  invite: (id: string, body: InviteRequest) =>
    send<ParticipantResponse>("POST", path(id, "/participants"), body),
  updateParticipant: (
    id: string,
    participantId: string,
    body: UpdateParticipantRequest,
  ) =>
    send<ParticipantResponse>(
      "PATCH",
      path(id, `/participants/${participantId}`),
      body,
    ),
  removeParticipant: (id: string, participantId: string) =>
    request(path(id, `/participants/${participantId}`), { method: "DELETE" }),
  share: (id: string, participantId: string, messageIds: string[]) =>
    send("POST", path(id, `/participants/${participantId}/share`), {
      messageIds,
    }),

  runActivity: (id: string, runId: string) =>
    request<RunActivityResponse>(path(id, `/runs/${runId}/activity`)),
  cancelRun: (id: string, runId: string) =>
    send("POST", path(id, `/runs/${runId}/cancel`)),
  retryRun: (id: string, runId: string) =>
    send<RetryRunResponse>("POST", path(id, `/runs/${runId}/retry`)),
  respond: (id: string, approvalId: string, response: ApprovalResponse) =>
    send("POST", path(id, `/approvals/${approvalId}`), { response }),
  discuss: (id: string, body: DiscussionRequest) =>
    send("POST", path(id, "/discussion"), body),
};

export const agentsApi = {
  environments: async () => {
    const response = await request<EnvironmentsResponse>("/api/environments");
    for (const { agents } of response.environments)
      for (const { capabilities } of agents)
        capabilities.accessLevels = accessOptions(capabilities.accessLevels);
    return response;
  },
  addEnvironment: (body: AddEnvironmentRequest) =>
    send<AddEnvironmentResponse>("POST", "/api/environments", body),
  removeEnvironment: (id: string) =>
    request(`/api/environments/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  models: ({ environmentId, adapterId }: AgentRef) =>
    request<AgentModelsResponse>(
      `/api/environments/${encodeURIComponent(environmentId)}/agents/${encodeURIComponent(adapterId)}/models`,
    ),
  sessions: (query: Record<string, string> = {}) =>
    request<SessionsResponse>(`/api/sessions?${new URLSearchParams(query)}`),
};
