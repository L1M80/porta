import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import {
  chatOutbox,
  isInThread,
  NEW_CHAT,
  newChatOutbox,
  threadOutbox,
  type NewChatRequest,
} from "../api/outboxes";
import { threadsApi } from "../api/threads";
import type { ThreadSummary } from "../contract";
import { uploaded } from "../test/images";
import { message, snapshot } from "../test/threads";

vi.mock("../api/threads");

const sendMessage = vi.spyOn(api, "sendMessage");
const startConversation = vi.spyOn(api, "startConversation");
const lost = new Error("The connection was lost.");

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});

describe("a message for a thread", () => {
  const request = { clientMessageId: "c1", text: "Why?", to: ["codex"] };

  it("comes back with its place in the thread", async () => {
    vi.mocked(threadsApi.post).mockResolvedValue({ message: message("m1", 8) });
    expect(await threadOutbox.send("th_1", request)).toBe(8);
    expect(threadsApi.post).toHaveBeenCalledWith("th_1", request);
  });

  it("is there once the thread shows it, or has gone on since", () => {
    const own = message("m1", 8, { clientMessageId: "c1" });
    expect(isInThread([own], 8)({ request })).toBe(true);
    expect(isInThread([], 99)({ request })).toBe(false);
    expect(isInThread([], 7)({ request, accepted: 8 })).toBe(false);
    expect(isInThread([], 8)({ request, accepted: 8 })).toBe(true);
  });
});

describe("a message for Antigravity", () => {
  const request = {
    clientMessageId: "c1",
    text: " Why? ",
    model: "MODEL_1",
    plannerType: "planning",
  } as const;

  it("goes out with its model, its mode and its pictures", async () => {
    await chatOutbox.send("chat", { ...request, images: [uploaded("a")] });
    expect(sendMessage).toHaveBeenCalledWith(
      "chat",
      [{ type: "text", text: "Why?" }],
      "c1",
      "MODEL_1",
      [{ mimeType: "image/png", inlineData: btoa("a") }],
      "planning",
      true,
    );
  });

  it("has some text even when it is only a picture", async () => {
    await chatOutbox.send("chat", { ...request, text: "" });
    expect(sendMessage.mock.calls[0][1]).toEqual([{ type: "text", text: " " }]);
  });
});

describe("the first message of a chat", () => {
  const request: NewChatRequest = {
    clientMessageId: "c1",
    text: "Speed it up",
    agent: { environmentId: "local", adapterId: "codex" },
    folder: { name: "porta", path: "/work/porta" },
    access: "ask",
    project: "porta",
    model: "MODEL_1",
    plannerType: "conversational",
  };
  const start = (more: Partial<NewChatRequest> = {}) =>
    newChatOutbox.send(NEW_CHAT, { ...request, ...more });

  it("begins a thread with every agent but Antigravity alone", async () => {
    vi.mocked(threadsApi.create).mockResolvedValue({
      thread: snapshot().thread as ThreadSummary,
      created: true,
    });
    const images = [uploaded("a")];
    expect(await start({ images })).toEqual({ id: "th_1", url: "/porta/th_1" });
    expect(threadsApi.create).toHaveBeenCalledWith({
      project: { name: "porta", path: "/work/porta" },
      agents: [
        {
          ...request.agent,
          access: "ask",
          cwd: "/work/porta",
          model: "MODEL_1",
        },
      ],
      message: { clientMessageId: "c1", text: "Speed it up", images },
    });

    // Porta names a project after its folder.
    await start({ folder: { path: "/work/mobile" } });
    const [body] = vi.mocked(threadsApi.create).mock.lastCall!;
    expect(body).not.toHaveProperty("project");
    expect(body.agents[0].cwd).toBe("/work/mobile");

    const agent = { environmentId: "local", adapterId: "antigravity" };
    const others = [
      { ...request.agent, access: "edit", cwd: "/work" } as const,
    ];
    await start({ agent, others, model: undefined });
    expect(vi.mocked(threadsApi.create).mock.lastCall![0].agents).toEqual([
      { ...agent, access: "ask", cwd: "/work/porta" },
      ...others,
    ]);
    expect(startConversation).not.toHaveBeenCalled();
  });

  describe("with Antigravity", () => {
    const agent = { environmentId: "local", adapterId: "antigravity" };
    const folder = { uri: "file:///work/porta", path: "/work/porta" };

    it("begins a conversation, and is sent there", async () => {
      startConversation.mockResolvedValue({ cascadeId: "chat" });
      sendMessage.mockRejectedValue(lost);
      expect(await start({ agent, folder })).toEqual({
        id: "chat",
        url: "/porta/chat",
      });
      expect(startConversation).toHaveBeenCalledWith(folder.uri, true);

      // From here on, the chat has it, and says what became of it.
      const { clientMessageId, text, model, plannerType } = request;
      await vi.waitFor(() =>
        expect(chatOutbox.list("chat")).toEqual([
          {
            request: { clientMessageId, text, model, plannerType },
            problem: "Failed to send: The connection was lost.",
          },
        ]),
      );
    });

    it("stays when there is no conversation", async () => {
      startConversation.mockRejectedValue(lost);
      expect(await start({ agent, folder })).toBeUndefined();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(newChatOutbox.list(NEW_CHAT).at(-1)?.problem).toBe(
        "Failed to send: The connection was lost.",
      );
    });
  });
});
