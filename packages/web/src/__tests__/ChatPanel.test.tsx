import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { ChatPanel } from "../components/ChatPanel";
import type { TranscriptStream } from "../hooks/useTranscriptStream";
import type { ApprovalItem, ApprovalOption, TranscriptItem } from "../contract";
import { toTurns } from "../transforms/chatTurns";
import { itemsToMessages } from "../transforms/itemsToMessages";

type Outgoing = ComponentProps<typeof ChatPanel>["outgoing"];

/** Renders the panel. `update` shows it with another state of the chat. */
function renderPanel(first: Partial<TranscriptStream>, outgoing: Outgoing = []) {
  const onRevert = vi.fn();
  const onRespond = vi.fn().mockResolvedValue(undefined);
  const onShowTurn = vi.fn();
  const panel = (more: Partial<TranscriptStream>) => {
    const transcript = {
      items: [],
      offset: 0,
      loading: false,
      loadFailed: false,
      versionProblem: null,
      hasMore: false,
      wsRunning: false,
      loadOlder: async () => 0,
      refresh: () => {},
      hardRefresh: () => {},
      ...more,
    };
    const { items, offset, hasMore, wsRunning } = transcript;
    const turns = toTurns(itemsToMessages(items, offset), hasMore);
    const isWorking = wsRunning || outgoing.length > 0;
    return (
      <ChatPanel
        transcript={transcript}
        turns={turns}
        live={wsRunning ? turns.at(-1) : undefined}
        state={isWorking ? "Thinking…" : undefined}
        onShowTurn={onShowTurn}
        outgoing={outgoing}
        onSendAgain={() => {}}
        onDiscard={() => {}}
        onRevert={onRevert}
        onRespond={onRespond}
      />
    );
  };
  const { rerender } = render(panel(first));
  return {
    onRevert,
    onRespond,
    onShowTurn,
    update: (next: Partial<TranscriptStream>) => rerender(panel(next)),
  };
}

const options: ApprovalOption[] = [
  { id: "deny", intent: "deny", label: "Deny" },
  { id: "allow", intent: "allow", label: "Allow" },
];

function webApproval(id: string, subject: string): ApprovalItem {
  return {
    kind: "approval",
    status: "waiting",
    request: { id, kind: "tool", title: "Allow web access to:", subject, options },
  };
}

const textQuestion: ApprovalItem = {
  kind: "approval",
  status: "waiting",
  request: {
    id: "question-1",
    kind: "question",
    title: "Input requested",
    options,
    questions: [
      { id: "0", text: "Name it", options: [], multiSelect: false, allowsText: true },
    ],
  },
};

const user = (text: string): TranscriptItem => ({ kind: "user_message", text });
const agent = (text: string, reasoning?: string): TranscriptItem => ({
  kind: "agent_message",
  text,
  reasoning,
});
const ran = (command: string): TranscriptItem => ({ kind: "command", command });

describe("ChatPanel", () => {
  describe("requests of the agent", () => {
    it("sends an answer with the ID of its request", async () => {
      const { onRespond } = renderPanel({
        items: [webApproval("web-1", "example.com")],
        wsRunning: true,
      });

      expect(screen.getByText("example.com")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Deny" }));

      expect(onRespond).toHaveBeenCalledExactlyOnceWith("web-1", {
        optionId: "deny",
      });
    });

    it("sends the answer to a command with the ID of its request", async () => {
      const { onRespond } = renderPanel({
        items: [
          {
            kind: "command",
            status: "waiting",
            command: "npm test",
            approval: {
              id: "command-1",
              kind: "command",
              title: "Run this command?",
              options,
            },
          },
        ],
      });

      await userEvent.click(screen.getByRole("button", { name: "Allow" }));

      expect(onRespond).toHaveBeenCalledExactlyOnceWith("command-1", {
        optionId: "allow",
      });
    });

    it("allows a second request at the same position", async () => {
      const { onRespond, update } = renderPanel({
        items: [webApproval("web-1", "example.com")],
      });
      await userEvent.click(screen.getByRole("button", { name: "Allow" }));

      update({ items: [webApproval("web-2", "example.org")] });
      expect(screen.getByText("example.org")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Deny" }));

      expect(onRespond).toHaveBeenLastCalledWith("web-2", { optionId: "deny" });
    });

    it("shows a question that Porta cannot answer, but takes no answer", () => {
      renderPanel({
        items: [
          { ...textQuestion, request: { ...textQuestion.request, options: [] } },
        ],
      });

      expect(screen.getByText("Name it")).toBeInTheDocument();
      expect(screen.getByRole("textbox")).toBeDisabled();
      expect(screen.queryByText("Submit")).not.toBeInTheDocument();
    });

    it("says that a command waits, also when Porta cannot approve it", () => {
      const { request } = webApproval("command-1", "npm test");
      renderPanel({
        items: [
          {
            kind: "command",
            status: "waiting",
            command: "npm test",
            approval: { ...request, options: [] },
          },
        ],
      });

      expect(screen.getByText("npm test")).toBeInTheDocument();
      expect(screen.getByText("Answer this in the agent's own app.")).toBeInTheDocument();
      expect(screen.queryByText("Allow")).not.toBeInTheDocument();
    });

    it("keeps a half-written answer when older items load above it", async () => {
      const { update } = renderPanel({ items: [textQuestion], offset: 100 });
      await userEvent.type(screen.getByRole("textbox"), "Port");

      update({ items: [user("Hello"), agent("Hi"), textQuestion], offset: 98 });

      expect(screen.getByText("Hi")).toBeInTheDocument();
      expect(screen.getByRole("textbox")).toHaveValue("Port");
    });
  });

  it("shows below everything else that Antigravity is at work", () => {
    const request = {
      clientMessageId: "o1",
      text: "And then?",
      model: "m",
      plannerType: "conversational" as const,
    };
    const dots = () => document.querySelector<HTMLElement>(".typing-indicator");
    const { update } = renderPanel({ items: [user("Go")], wsRunning: true });
    expect(dots()).not.toBeNull();
    update({ items: [user("Go")] });
    expect(dots()).toBeNull();

    // The message has not arrived there yet.
    renderPanel({ items: [user("Go")] }, [{ request }]);
    const message = screen.getByText("And then?").closest(".message")!;
    expect(message.nextElementSibling).toContainElement(dots());
  });

  it("says what has ended a turn", () => {
    renderPanel({
      items: [user("Go"), { kind: "error", message: "Overloaded" }],
    });

    expect(screen.getByText("Overloaded")).toBeInTheDocument();
  });

  describe("the work of the agent", () => {
    const lines = () => screen.queryAllByTitle("Show activity");
    const messages = () =>
      [...document.querySelectorAll(".message")].map((message) =>
        message.textContent?.trim(),
      );
    const items = [
      user("Hello"),
      agent("Hi"),
      user("Look around"),
      agent("", "They want to see the files."),
      ran("ls"),
      { kind: "tool", category: "read", summary: "Read a.ts" },
      agent("I have found it.", "That was easy."),
      { kind: "subagent", action: "invoke", title: "Scout", agents: [] },
      ran("pwd"),
      agent("Done."),
    ] satisfies TranscriptItem[];

    it("is a single line in each turn, which leads there", async () => {
      const { onShowTurn } = renderPanel({ items, offset: 10 });
      expect(messages()).toEqual([
        "Hello",
        "Hi",
        "Look around",
        "I have found it.",
        "Done.",
      ]);
      // Nothing happened in the first turn.
      const [line, ...others] = lines();
      expect(others).toEqual([]);
      expect(line).toHaveTextContent(/^6 steps$/);
      expect(line.previousElementSibling).toHaveTextContent("Done.");
      await userEvent.click(line);
      expect(onShowTurn).toHaveBeenCalledOnce();
      expect(onShowTurn.mock.lastCall![0]).toMatchObject({ start: 12 });
    });

    it("keeps its line from the beginning to the end of a turn", () => {
      const show = (count: number, wsRunning = true) =>
        update({ items: items.slice(0, count), offset: 10, wsRunning });
      const { update } = renderPanel({
        items: items.slice(0, 3),
        offset: 10,
        wsRunning: true,
      });
      const [line, ...others] = lines();
      expect(others).toEqual([]);
      expect(line).toHaveTextContent(/^Thinking…$/);
      show(5);
      expect(line).toHaveTextContent(/^Thinking…2 steps$/);
      show(items.length);
      expect(line).toHaveTextContent(/^Thinking…6 steps$/);
      show(items.length, false);
      expect(line).toHaveTextContent(/^6 steps$/);
      expect(lines()).toEqual([line]);

      // Also when the page gets to know the turns before.
      update({
        items: [user("Before"), ran("cd"), ran("cd"), ...items],
        offset: 7,
      });
      expect(lines()).toHaveLength(2);
      expect(lines()[1]).toBe(line);
    });

    it("says that there is more than the page has loaded", () => {
      const cut = items.slice(4);
      const { update } = renderPanel({ items: cut, offset: 14, hasMore: true });
      expect(lines()[0]).toHaveTextContent(/^5\+ steps$/);
      update({ items, offset: 10, hasMore: true });
      expect(lines()[0]).toHaveTextContent(/^6 steps$/);
    });
  });

  it("reverts to a message by its place in the whole transcript", async () => {
    const { onRevert } = renderPanel({
      items: [user("First"), { kind: "hidden" }, agent("Second")],
      offset: 150,
    });

    const [first, second] = screen.getAllByTitle("Revert");
    await userEvent.click(first);
    expect(onRevert.mock.lastCall![0]).toMatchObject({
      role: "user",
      stepIndex: 150,
      content: "First",
    });
    await userEvent.click(second);
    expect(onRevert.mock.lastCall![0]).toMatchObject({
      role: "assistant",
      stepIndex: 152,
    });
  });

  it("opens an attachment in full size", async () => {
    renderPanel({
      items: [
        {
          kind: "user_message",
          text: "",
          attachments: [{ mimeType: "image/png", data: "aW1n" }],
        },
      ],
    });

    await userEvent.click(screen.getByAltText("attachment"));

    expect(screen.getByAltText("Expanded")).toHaveAttribute(
      "src",
      "data:image/png;base64,aW1n",
    );
  });

  it("says that a chat could not be loaded, but only in place of nothing", () => {
    const problem = "Porta cannot be reached. Trying again…";
    const { update } = renderPanel({ loadFailed: true, problem });
    expect(screen.getByRole("alert")).toHaveTextContent(problem);

    update({ loadFailed: true, items: [user("Cached")] });
    expect(screen.getByText("Cached")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not call a chat empty before it has looked at older items", () => {
    const { update } = renderPanel({
      items: [{ kind: "hidden" }],
      offset: 100,
      hasMore: true,
    });
    expect(screen.queryByText("No messages yet")).not.toBeInTheDocument();

    update({ items: [{ kind: "hidden" }] });
    expect(screen.getByText("No messages yet")).toBeInTheDocument();
  });

  it("shows a version problem in place of the conversation", () => {
    const problem = "Your Porta server is older than this app.";
    renderPanel({
      items: [user("Cached")],
      loading: true,
      versionProblem: problem,
    });

    expect(screen.getByRole("alert")).toHaveTextContent(problem);
    expect(screen.queryByText("Cached")).not.toBeInTheDocument();
    expect(document.querySelector(".loading-spinner")).toBeNull();
  });
});
