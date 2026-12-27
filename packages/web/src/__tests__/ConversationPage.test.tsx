import { useState } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { chatOutbox } from "../api/outboxes";
import { ConversationPage } from "../components/ConversationPage";
import type { TranscriptItem } from "../contract";
import { useImagePicker } from "../hooks/useImagePicker";
import {
  useTranscriptStream,
  type TranscriptStream,
} from "../hooks/useTranscriptStream";

vi.mock("../hooks/useTranscriptStream");
vi.mock("../hooks/useChatNotifications");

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

/** Opens a chat. The returned function changes what Antigravity says. */
function openChat(
  first: Partial<TranscriptStream> = {},
  { id = "c1", unavailable }: { id?: string; unavailable?: string } = {},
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
        project="porta"
        unavailable={unavailable}
        modelChoice={modelChoice}
        text={text}
        onTextChange={setText}
        picker={useImagePicker(id)}
        notificationsEnabled={false}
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

beforeEach(() => {
  localStorage.clear();
  for (const id of ["c1", "c2"]) chatOutbox.clear(id);
  vi.resetAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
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
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Not sent. offline",
      );
      expect(shown()).toEqual(["Go"]);
      first.close();
      const other = openChat({}, { id: "c2" });
      expect(shown()).toEqual([]);
      other.close();

      openChat();
      expect(shown()).toEqual(["Go"]);
      await click("Send again");
      await screen.findByRole("alert");
      const ids = sendMessage.mock.calls.map(([, , id]) => id);
      expect(ids[1]).toBe(ids[0]);

      await userEvent.type(field(), "And why?");
      await click("Edit");
      expect(field()).toHaveValue("Go\n\nAnd why?");
      expect(shown()).toEqual([]);
      await userEvent.type(field(), "{Enter}");
      await screen.findByRole("alert");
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

  it("says what Antigravity does, at the top and in the chat", () => {
    const change = openChat({
      items: [
        user("Go"),
        { kind: "command", command: "pnpm test", status: "running" },
      ],
      wsRunning: true,
    });
    expect(header().getByText("Antigravity")).toBeVisible();
    expect(header().getByText("Running a command…")).toBeVisible();
    expect(screen.getAllByText("Running a command…")).toHaveLength(2);

    change({ items: [user("Go"), agent("Done.")] });
    expect(screen.queryByText("Running a command…")).toBeNull();
  });

  it("stops Antigravity, and offers it again when that fails", async () => {
    let answer!: { arrive: () => void; fail: () => void };
    stop.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          const fail = () => reject(new Error("No answer"));
          answer = { arrive: () => resolve(undefined), fail };
        }),
    );
    const change = openChat({ items: [user("Go")], wsRunning: true });
    const button = () => screen.queryByRole("button", { name: "Stop" });
    await userEvent.click(button()!);
    expect(stop).toHaveBeenCalledExactlyOnceWith("c1");
    expect(header().getByText("Stopping…")).toBeVisible();
    expect(button()).toBeNull();

    await act(async () => answer.fail());
    expect(screen.getByRole("alert")).toHaveTextContent("No answer");
    await userEvent.click(button()!);
    await act(async () => answer.arrive());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(header().getByText("Stopping…")).toBeVisible();
    expect(refresh).toHaveBeenCalled();

    change({ items: [user("Go")] });
    expect(header().queryByText("Stopping…")).toBeNull();
    // The next turn is a new one.
    change({ items: [user("Go"), user("Go on")], wsRunning: true });
    expect(header().getByText("Thinking…")).toBeVisible();
  });

  it("asks again until Antigravity has stopped, but never stops the next turn", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    stop.mockResolvedValue(undefined);
    sendMessage.mockResolvedValue(undefined);
    const change = openChat({ items: [user("Go")], wsRunning: true });
    await click("Stop");
    // It can miss the first request, and one can get lost on its way.
    stop.mockRejectedValueOnce(new Error("offline"));
    await pass(2100);
    expect(stop).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("alert")).toBeNull();
    change({ items: [user("Go")] });
    await pass(3000);
    expect(stop).toHaveBeenCalledTimes(3);

    change({ items: [user("Go")], wsRunning: true });
    await click("Stop");
    expect(stop).toHaveBeenCalledTimes(4);
    await say("Go on");
    expect(header().getByText("Thinking…")).toBeVisible();
    await pass(3000);
    expect(stop).toHaveBeenCalledTimes(4);
    await click("Stop");
    expect(stop).toHaveBeenCalledTimes(5);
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
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();

    change({ items: [user("Go"), { ...waiting, status: "canceled" }] });
    expect(state()).toBeNull();
  });

  it("does not seem to go on after the last words", () => {
    openChat({ items: [user("Go"), agent("Done.")], wsRunning: true });
    expect(header().getByText("Writing…")).toBeVisible();
    expect(document.querySelector(".typing-indicator")).toBeNull();
  });

  describe("going back", () => {
    const items = [user("First"), agent("Second"), user("Third")];
    const goBackTo = (index: number) =>
      userEvent.click(screen.getAllByRole("button", { name: "Revert" })[index]);
    const confirm = () =>
      userEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Revert",
        }),
      );

    it("asks first, and puts the message back for another try", async () => {
      revert.mockResolvedValue(undefined);
      openChat({ items, offset: 150 });
      await goBackTo(2);
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "Go back to before this message?",
      );
      await click("Cancel");
      expect(revert).not.toHaveBeenCalled();

      await goBackTo(2);
      await confirm();
      expect(revert).toHaveBeenCalledExactlyOnceWith("c1", 151);
      expect(field()).toHaveValue("Third");
      expect(hardRefresh).toHaveBeenCalledOnce();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(field()).toHaveFocus();
    });

    it("puts back only what the human has written", async () => {
      revert.mockResolvedValue(undefined);
      openChat({ items, offset: 150 });
      await goBackTo(1);
      await confirm();
      expect(revert).toHaveBeenCalledExactlyOnceWith("c1", 150);
      expect(field()).toHaveValue("");
    });

    it("changes nothing when it fails", async () => {
      revert.mockRejectedValue(new Error("No answer"));
      openChat({ items, offset: 150 });
      await goBackTo(2);
      await confirm();
      expect(
        within(screen.getByRole("dialog")).getByRole("alert"),
      ).toHaveTextContent("No answer");
      expect(field()).toHaveValue("");
      expect(hardRefresh).not.toHaveBeenCalled();
    });

    it("is not offered where nothing would be left", () => {
      openChat({ items });
      const [first, ...others] = document.querySelectorAll(".message");
      const buttonIn = (element: Element) =>
        within(element as HTMLElement).queryByRole("button", {
          name: "Revert",
        });
      expect(buttonIn(first)).toBeNull();
      expect(others.map(buttonIn)).not.toContain(null);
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
      return alert.closest(".chat-area, .composer")?.classList[0];
    };
    const change = openChat({ items: [user("Go")], ...lost });
    expect(placeOfAlert()).toBe("composer");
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
