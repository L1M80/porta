import { useState } from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { chatOutbox } from "../api/outboxes";
import { ConversationPage } from "../components/ConversationPage";
import type { TranscriptItem } from "../contract";
import { useImagePicker } from "../hooks/useImagePicker";
import {
  useTranscriptStream,
  type TranscriptStream,
} from "../hooks/useTranscriptStream";
import type { ConversationSummary } from "../types";
import { showBrowserNotification } from "../utils/browserNotifications";

vi.mock("../hooks/useTranscriptStream");
vi.mock("../utils/browserNotifications");

const sendMessage = vi.spyOn(api, "sendMessage");
const stop = vi.spyOn(api, "stop");
const revert = vi.spyOn(api, "revert");
const respond = vi.spyOn(api, "respondToApproval");
const onChanged = vi.fn();
const refresh = vi.fn();
const hardRefresh = vi.fn();

const user = (text: string, clientMessageId?: string): TranscriptItem => ({
  kind: "user_message",
  text,
  clientMessageId,
});
const agent = (text: string): TranscriptItem => ({
  kind: "agent_message",
  text,
});

const modelChoice = {
  list: { models: [], failed: false, load: () => {} },
  model: "MODEL_1",
  setModel: () => {},
  mode: "planning" as const,
  setMode: () => {},
};

interface Options {
  id?: string;
  /** Why Antigravity cannot be asked. */
  unavailable?: string;
  /** Porta has only Antigravity. */
  isAlone?: boolean;
  /** What the list of conversations says about it. */
  status?: "IDLE" | "RUNNING";
}

/** Opens a chat. The returned function changes what Antigravity says. */
function openChat(
  first: Partial<TranscriptStream> = {},
  { id = "c1", unavailable, isAlone, status }: Options = {},
) {
  const stream = (more: Partial<TranscriptStream>) =>
    vi.mocked(useTranscriptStream).mockReturnValue({
      items: [],
      offset: 0,
      loading: false,
      loadFailed: false,
      versionProblem: null,
      hasMore: false,
      wsRunning: false,
      loadOlder: vi.fn().mockResolvedValue(0),
      refresh,
      hardRefresh,
      ...more,
    });
  function Page() {
    const [text, setText] = useState("");
    return (
      <ConversationPage
        conversationId={id}
        summary={
          status &&
          ({
            summary: "The cache",
            stepCount: 7,
            status: `CASCADE_RUN_STATUS_${status}`,
          } as ConversationSummary)
        }
        project="porta"
        isConnected={!unavailable}
        unavailable={unavailable}
        hasOthers={!isAlone}
        browserNotificationsEnabled
        modelChoice={modelChoice}
        text={text}
        onTextChange={setText}
        picker={useImagePicker(id)}
        onMenuToggle={() => {}}
        onChanged={onChanged}
      />
    );
  }
  stream(first);
  const { rerender, unmount } = render(<Page />);
  const change = (more: Partial<TranscriptStream>) => {
    stream(more);
    act(() => rerender(<Page />));
  };
  return Object.assign(change, { close: unmount });
}

const field = () => screen.getByRole("textbox", { name: "Message" });
const say = (text: string) => userEvent.type(field(), `${text}{Enter}`);
const click = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));
/** The messages, and what is written below them. */
const shown = () =>
  [...document.querySelectorAll(".message.user .message-body")].map((message) =>
    message.textContent?.trim(),
  );
const header = () => within(document.querySelector(".main-header")!);
const failure = () => screen.findByRole("alert");

beforeEach(() => {
  localStorage.clear();
  for (const id of ["c1", "c2"]) chatOutbox.clear(id);
  vi.resetAllMocks();
});

describe("ConversationPage", () => {
  describe("a message on its way", () => {
    it("is there at once, and only once", async () => {
      sendMessage.mockResolvedValue(undefined);
      const change = openChat({ items: [user("Go")] });
      await say("Go");
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
        "c1",
        [{ type: "text", text: "Go" }],
        expect.any(String),
        "MODEL_1",
        undefined,
        "planning",
        true,
      );
      expect(field()).toHaveValue("");
      // The other one has the same text, but it is not the same message.
      expect(shown()).toEqual(["Go", "Go"]);
      expect(refresh).toHaveBeenCalled();
      expect(onChanged).toHaveBeenCalled();
      // So it has its height already, and nothing moves later.
      expect(screen.getAllByRole("button", { name: "Copy" })).toHaveLength(2);

      const [[, , clientMessageId]] = sendMessage.mock.calls;
      change({ items: [user("Go"), user("Go", clientMessageId)] });
      expect(shown()).toEqual(["Go", "Go"]);
      expect(chatOutbox.list("c1")).toEqual([]);
    });

    it("keeps the agent at work until the chat has it", async () => {
      let arrive!: () => void;
      sendMessage.mockReturnValue(
        new Promise((resolve) => (arrive = () => resolve(undefined))),
      );
      const change = openChat({ items: [user("Hi"), agent("Hello")] });
      expect(header().queryByText("Thinking…")).toBeNull();
      await say("Go");
      expect(header().getByText("Thinking…")).toBeVisible();
      expect(
        screen.getAllByRole("button", { name: "Revert" })[0],
      ).toBeDisabled();
      await act(async () => arrive());
      expect(header().getByText("Thinking…")).toBeVisible();

      const [[, , clientMessageId]] = sendMessage.mock.calls;
      change({ items: [user("Go", clientMessageId), agent("Done.")] });
      expect(header().queryByText("Thinking…")).toBeNull();
    });

    it("stays until it is sent, edited or discarded, also after a look at another chat", async () => {
      sendMessage.mockRejectedValue(new Error("offline"));
      const first = openChat();
      await say("Go");
      expect(await failure()).toHaveTextContent("Failed to send: offline");
      expect(shown()).toEqual(["Go"]);
      first.close();
      const other = openChat({}, { id: "c2" });
      expect(shown()).toEqual([]);
      other.close();

      openChat();
      expect(shown()).toEqual(["Go"]);
      await click("Send again");
      await failure();
      const ids = sendMessage.mock.calls.map(([, , id]) => id);
      expect(ids[1]).toBe(ids[0]);

      await userEvent.type(field(), "And why?");
      await click("Edit");
      expect(field()).toHaveValue("Go\n\nAnd why?");
      expect(shown()).toEqual([]);
      await userEvent.type(field(), "{Enter}");
      await failure();
      await click("Discard");
      expect(shown()).toEqual([]);
      expect(field()).toHaveValue("");
    });

    it("is gone when the chat has it by now, even if it did not say so", async () => {
      sendMessage.mockResolvedValue(undefined);
      const { close } = openChat();
      await say("Go");
      expect(shown()).toEqual(["Go"]);
      close();
      openChat({ items: [user("Go")] });
      expect(shown()).toEqual(["Go"]);
    });

    it("is gone as well when it arrived while another chat was open", async () => {
      let accept!: (nothing: undefined) => void;
      sendMessage.mockReturnValue(new Promise((resolve) => (accept = resolve)));
      const { close } = openChat();
      await say("Go");
      close();
      await act(async () => accept(undefined));
      openChat({ items: [user("Go")] });
      expect(shown()).toEqual(["Go"]);
    });
  });

  it("says at the top what Antigravity does", () => {
    const change = openChat({
      items: [
        user("Go"),
        { kind: "command", command: "pnpm test", status: "running" },
      ],
      wsRunning: true,
    });
    expect(header().getByText("Antigravity")).toBeVisible();
    expect(header().getByText("Running a command…")).toBeVisible();
    expect(document.querySelector(".typing-indicator")).not.toBeNull();

    change({ items: [user("Go"), agent("Done.")], wsRunning: true });
    expect(header().getByText("Writing…")).toBeVisible();
    change({ items: [user("Go"), agent("Done.")] });
    expect(header().queryByText("Writing…")).toBeNull();
    expect(document.querySelector(".typing-indicator")).toBeNull();
  });

  it("does not name Antigravity where there is nobody else", () => {
    openChat(
      { items: [user("Go")], wsRunning: true },
      { isAlone: true, status: "RUNNING" },
    );
    expect(header().getByRole("heading")).toHaveTextContent("The cache");
    expect(document.querySelector(".main-header-agents")).toBeNull();
  });

  it("stops Antigravity, and offers it as long as that goes on", async () => {
    stop.mockRejectedValueOnce(new Error("No answer"));
    stop.mockResolvedValueOnce(undefined);
    const items = [user("Go")];
    const change = openChat({ items, wsRunning: true });
    await click("Stop generation");
    expect(stop).toHaveBeenCalledExactlyOnceWith("c1");
    expect(await failure()).toHaveTextContent("No answer");
    expect(refresh).not.toHaveBeenCalled();

    await click("Stop generation");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(refresh).toHaveBeenCalledOnce();
    expect(onChanged).toHaveBeenCalledOnce();

    change({ items });
    expect(
      screen.queryByRole("button", { name: "Stop generation" }),
    ).toBeNull();
  });

  it("can stop a chat of which only the list says that it goes on", async () => {
    stop.mockResolvedValue(undefined);
    openChat({ items: [user("Go")] }, { status: "RUNNING" });
    await click("Stop generation");
    expect(stop).toHaveBeenCalledExactlyOnceWith("c1");
  });

  it("says that it needs an answer, although Antigravity rests until then", async () => {
    const waiting: TranscriptItem = {
      kind: "approval",
      status: "waiting",
      request: { id: "1", kind: "tool", title: "Allow?", options: [] },
    };
    const items = [user("Go"), waiting];
    const change = openChat({ items, offset: 10, wsRunning: true });
    const state = () => header().queryByText("Needs your answer");
    expect(state()).toBeVisible();
    change({ items, offset: 10 });
    expect(state()).toBeVisible();
    // Nothing goes on that would be in the way.
    expect(screen.getByRole("button", { name: "Revert" })).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Stop generation" }),
    ).toBeNull();

    change({ items: [user("Go"), { ...waiting, status: "canceled" }] });
    expect(state()).toBeNull();
  });

  describe("going back", () => {
    const items = [user("First"), agent("Second"), user("Third")];
    const goBackTo = (index: number) =>
      userEvent.click(screen.getAllByRole("button", { name: "Revert" })[index]);

    it("puts the message back for another try", async () => {
      revert.mockResolvedValue(undefined);
      openChat({ items, offset: 150 });
      await userEvent.type(field(), "And why?");
      await goBackTo(2);
      // The step before it becomes the last one.
      expect(revert).toHaveBeenCalledExactlyOnceWith("c1", 151);
      expect(field()).toHaveValue("Third\n\nAnd why?");
      expect(hardRefresh).toHaveBeenCalledOnce();
      expect(onChanged).toHaveBeenCalledOnce();
    });

    it("puts back only what the human has written", async () => {
      revert.mockResolvedValue(undefined);
      openChat({ items, offset: 150 });
      await goBackTo(1);
      expect(revert).toHaveBeenCalledExactlyOnceWith("c1", 150);
      expect(field()).toHaveValue("");
    });

    it("begins again with the first message", async () => {
      revert.mockResolvedValue(undefined);
      openChat({ items });
      await goBackTo(0);
      expect(revert).toHaveBeenCalledExactlyOnceWith("c1", 0);
      expect(field()).toHaveValue("First");
    });

    it("changes nothing when it fails", async () => {
      revert.mockRejectedValue(new Error("No answer"));
      openChat({ items, offset: 150 });
      await goBackTo(2);
      expect(await failure()).toHaveTextContent("No answer");
      expect(field()).toHaveValue("");
      expect(hardRefresh).not.toHaveBeenCalled();
    });
  });

  it("shows notifications about what happens while nobody looks", () => {
    const items = [user("Go")];
    const change = openChat(
      { items, wsRunning: true },
      { status: "IDLE", id: "c2" },
    );
    // Without this, the page would hear nothing in the background.
    expect(useTranscriptStream).toHaveBeenLastCalledWith(
      "c2",
      7,
      onChanged,
      true,
    );
    change({ items: [...items, agent("Done.")] });
    expect(showBrowserNotification).toHaveBeenCalledExactlyOnceWith({
      title: "Porta job finished",
      body: "Done.",
      tag: "porta:c2:run-finished",
    });
  });

  it("looks again after an answer to a request, also when somebody was faster", async () => {
    const options = [{ id: "allow", intent: "allow" as const, label: "Allow" }];
    const request = {
      id: "web-1",
      kind: "tool" as const,
      title: "Allow web access to:",
      subject: "example.com",
      options,
    };
    openChat({
      items: [user("Go"), { kind: "approval", status: "waiting", request }],
      wsRunning: true,
    });
    respond.mockRejectedValue(new Error("This request is closed."));
    await click("Allow");
    expect(respond).toHaveBeenCalledWith("c1", {
      approvalId: "web-1",
      response: { optionId: "allow" },
    });
    expect(await screen.findByText(/This request is closed/)).toBeVisible();
    expect(refresh).toHaveBeenCalled();
  });

  it("says above the composer that the line is down, or in place of the chat", () => {
    const problem = "Porta cannot be reached. Trying again…";
    const lost = { loadFailed: true, problem };
    const placeOfAlert = () => {
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent(problem);
      return alert.closest(".chat-area, .chat-input-area")?.classList[0];
    };
    const change = openChat({ items: [user("Go")], ...lost });
    expect(placeOfAlert()).toBe("chat-input-area");
    expect(shown()).toEqual(["Go"]);
    // What was written until then can still go out later.
    expect(field()).toBeEnabled();

    change(lost);
    expect(placeOfAlert()).toBe("chat-area");
    change({ items: [user("Go")] });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why Antigravity cannot be asked, and still shows the chat", () => {
    openChat(
      { items: [user("Go")] },
      { unavailable: "Antigravity is not running." },
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Antigravity is not running.",
    );
    expect(field()).toBeDisabled();
    expect(shown()).toEqual(["Go"]);
  });
});
