/** The three ways of a message: into a thread, to Antigravity, or to a new chat. */

import type {
  AccessLevel,
  AgentInvite,
  AgentRef,
  Message,
  PostMessageRequest,
} from "../contract";
import type { ProjectFolder } from "../transforms/projectFolders";
import type { GroupDelivery } from "../transforms/recipients";
import type { PlannerType } from "../types";
import { isSameAgent, LOCAL_ANTIGRAVITY } from "../utils/agents";
import { threadUrl } from "../utils/threadUrl";
import { api } from "./client";
import { Outbox, type OutgoingMessage, type OutgoingRequest } from "./outbox";
import { threadsApi } from "./threads";

// ── Into a thread ──

/** What comes back is the place of the message in the thread. */
export const threadOutbox = new Outbox<PostMessageRequest, number>(
  async (threadId, request) =>
    (await threadsApi.post(threadId, request)).message.seq,
);

/**
 * Tells whether the thread shows a message, or has gone on since.
 *
 * @param last Number of the last change that the thread has.
 */
export function isInThread(messages: Message[], last: number) {
  const arrived = new Set(messages.map((message) => message.clientMessageId));
  return ({
    request,
    accepted = Infinity,
  }: OutgoingMessage<PostMessageRequest, number>): boolean =>
    accepted <= last || arrived.has(request.clientMessageId);
}

// ── To Antigravity, in a chat of its own ──

interface AntigravityOptions {
  model?: string;
  plannerType: PlannerType;
}

export type ChatRequest = OutgoingRequest & AntigravityOptions;

export const chatOutbox = new Outbox<ChatRequest, true>(
  async (
    conversationId,
    { clientMessageId, text, images, model, plannerType },
  ) => {
    await api.sendMessage(
      conversationId,
      [{ type: "text", text: text.trim() || " " }],
      clientMessageId,
      model,
      images?.map(({ mimeType, data }) => ({ mimeType, inlineData: data })),
      plannerType,
      true,
    );
    return true;
  },
);

// ── To a chat that does not exist yet ──

/** All new chats stand under this name. None has an ID so far. */
export const NEW_CHAT = "new";

export interface NewChatRequest extends ChatRequest, GroupDelivery {
  agent: AgentRef;
  effort?: string;
  driverIndex?: number;
  /** Where the agent works. Without a name, Porta makes one from the path. */
  folder?: Partial<ProjectFolder>;
  access: AccessLevel;
  /** More agents that take part from the start. */
  others?: AgentInvite[];
  /** The project in the address of the page. */
  project?: string;
}

/** A chat that did not exist when its first message was written. */
export interface StartedChat {
  id: string;
  /** Keep an explicit group choice for these participants only. */
  group?: string[];
  /** The address of its page. */
  url: string;
}

export const newChatOutbox = new Outbox<NewChatRequest, StartedChat>(
  async (_, request) => {
    const {
      agent,
      effort,
      folder = {},
      access,
      others = [],
      project,
      ...message
    } = request;
    if (!isSameAgent(agent, LOCAL_ANTIGRAVITY) || others.length > 0) {
      const { clientMessageId, text, images, model } = message;
      const { name, path } = folder;
      const { thread } = await threadsApi.create({
        ...(name ? { project: { name, path } } : {}),
        agents: [
          {
            ...agent,
            access,
            cwd: path,
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
          },
          ...others,
        ].map((entry, index) =>
          request.driverIndex === index ? { ...entry, driver: true } : entry,
        ),
        message: {
          clientMessageId,
          text,
          ...(images ? { images } : {}),
          ...(request.parallel ? { parallel: true } : {}),
          ...(request.volunteers ? { volunteers: true } : {}),
        },
      });
      // A retry may find an existing thread. Only persist the original
      // group; removed participants stay in the thread's history.
      const group = thread.participants.filter((p) => p.kind === "agent");
      return {
        id: thread.id,
        url: threadUrl(thread),
        ...(request.volunteers &&
        group.length === others.length + 1 &&
        !group.some((p) => p.leftAt)
          ? { group: group.map(({ id }) => id) }
          : {}),
      };
    }
    const { cascadeId } = await api.startConversation(folder.uri, true);
    // From here on, the message belongs to the chat, whatever becomes of it.
    void chatOutbox.send(cascadeId, message);
    return {
      id: cascadeId,
      url: `/${encodeURIComponent(project ?? "unknown")}/${cascadeId}`,
    };
  },
);
