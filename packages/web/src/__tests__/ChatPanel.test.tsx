import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatPanel } from "../components/ChatPanel";
import { useTranscriptStream } from "../hooks/useTranscriptStream";
import type { ApprovalItem, ApprovalOption, TranscriptItem } from "../contract";

vi.mock("../hooks/useTranscriptStream", () => ({
  useTranscriptStream: vi.fn(),
}));

vi.mock("../hooks/useChatNotifications", () => ({
  useChatNotifications: vi.fn(),
}));

type Stream = ReturnType<typeof useTranscriptStream>;

function mockStream(stream: Partial<Stream>) {
  vi.mocked(useTranscriptStream).mockReturnValue({
    items: [],
    offset: 0,
    loading: false,
    loadFailed: false,
    versionProblem: null,
    hasMore: false,
    wsRunning: false,
    loadOlder: vi.fn().mockResolvedValue(0),
    refresh: vi.fn(),
    hardRefresh: vi.fn(),
    ...stream,
  });
}

/** Renders the panel. `update` shows it with another state of the stream. */
function renderPanel(stream: Partial<Stream>) {
  const props = {
    cascadeId: "cascade-1",
    onRevert: vi.fn(),
    onRespond: vi.fn().mockResolvedValue(undefined),
  };
  mockStream(stream);
  const { rerender } = render(<ChatPanel {...props} />);
  const update = (next: Partial<Stream>) => {
    mockStream(next);
    rerender(<ChatPanel {...props} />);
  };
  return { ...props, update };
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
const agent = (text: string): TranscriptItem => ({ kind: "agent_message", text });
const thinking = (plan: string, reasoningDuration: string): TranscriptItem => ({
  kind: "agent_message",
  text: "",
  reasoning: plan,
  reasoningDuration,
  plan,
});

describe("ChatPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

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

      expect(screen.getByText("Waiting for approval")).toBeInTheDocument();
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

  describe("implementation plan", () => {
    it("shows reasoning as a panel", () => {
      renderPanel({
        items: [
          {
            kind: "agent_message",
            text: "I will make the change.",
            reasoning: "Inspect the current chat UI, then expose the plan.",
            reasoningDuration: "3.4s",
          },
        ],
      });

      expect(screen.getByText("Implementation plan")).toBeInTheDocument();
      expect(screen.getByText("View")).toBeInTheDocument();
      expect(screen.getByText("3.4s")).toBeInTheDocument();
      expect(
        screen.getByText("Inspect the current chat UI, then expose the plan."),
      ).toBeInTheDocument();
    });

    it("shows the latest plan as a live panel while the agent works", () => {
      renderPanel({
        items: [
          user("Please implement this"),
          thinking("Look around.", "0.5s"),
          thinking("Inspect first, then patch the UI.", "1.2s"),
        ],
        wsRunning: true,
      });

      expect(screen.getByText("Live implementation plan")).toBeInTheDocument();
      expect(screen.getByText("Live")).toBeInTheDocument();
      expect(screen.getByText("Hide")).toBeInTheDocument();
      expect(
        document.querySelector(".pinned-implementation-plan-message"),
      ).toHaveTextContent("Inspect first, then patch the UI.");
    });

    it("keeps the plan pinned above the answer after the run ends", () => {
      const items = [
        user("Please implement this"),
        thinking("Inspect first, then patch the UI.", "1.2s"),
      ];
      const { update } = renderPanel({ items, offset: 100, wsRunning: true });
      expect(screen.getByText("Live implementation plan")).toBeInTheDocument();

      const finished = [...items, agent("Final answer.")];
      update({ items: finished, offset: 100 });
      expect(
        screen.queryByText("Live implementation plan"),
      ).not.toBeInTheDocument();
      expect(screen.queryByText("Live")).not.toBeInTheDocument();
      expectPlanAboveAnswer();

      update({ items: [user("Earlier"), ...finished], offset: 99 });
      expect(screen.getByText("Earlier")).toBeInTheDocument();
      expectPlanAboveAnswer();
    });

    function expectPlanAboveAnswer() {
      expect(screen.getAllByText("Implementation plan")).toHaveLength(1);
      const messages = [...document.querySelectorAll(".message")];
      const plan = messages.findIndex((message) =>
        message.matches(".pinned-implementation-plan-message"),
      );
      const answer = messages.findIndex((message) =>
        message.textContent?.includes("Final answer."),
      );
      expect(plan).toBeGreaterThan(0);
      expect(answer).toBe(plan + 1);
    }
  });

  it("reverts to a message by its place in the whole transcript", async () => {
    const { onRevert } = renderPanel({
      items: [user("First"), { kind: "hidden" }, agent("Second")],
      offset: 150,
    });

    const [first, second] = screen.getAllByTitle("Revert");
    await userEvent.click(first);
    expect(onRevert).toHaveBeenLastCalledWith(150, "First");
    await userEvent.click(second);
    expect(onRevert).toHaveBeenLastCalledWith(152, undefined);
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

  it("gives tool lines the icon of their category", () => {
    renderPanel({
      items: [
        { kind: "tool", category: "read", summary: "Viewed **main.ts**" },
        user("Go on"),
        { kind: "tool", category: "other", summary: "Stopped a command" },
      ],
    });

    expect(screen.getByText("main.ts")).toBeInTheDocument();
    const cards = [...document.querySelectorAll(".info-card")];
    expect(cards.map((card) => card.querySelectorAll("svg").length)).toEqual([
      1, 0,
    ]);
  });

  it("says that a chat could not be loaded, but only in place of nothing", () => {
    const { update } = renderPanel({ loadFailed: true });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load this chat. Trying again…",
    );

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
