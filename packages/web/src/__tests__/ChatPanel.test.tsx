import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatPanel } from "../components/ChatPanel";
import type { TranscriptStream } from "../hooks/useTranscriptStream";
import type { ApprovalItem, ApprovalOption, TranscriptItem } from "../contract";
import { aSecondLater } from "../test/time";

type Outgoing = ComponentProps<typeof ChatPanel>["outgoing"];

/** Renders the panel. `update` shows it with another state of the chat. */
function renderPanel(first: Partial<TranscriptStream>, outgoing: Outgoing = []) {
  const onRevert = vi.fn();
  const onRespond = vi.fn().mockResolvedValue(undefined);
  const panel = (transcript: Partial<TranscriptStream>) => (
    <ChatPanel
      transcript={{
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
        ...transcript,
      }}
      state={transcript.wsRunning ? "Thinking…" : undefined}
      outgoing={outgoing}
      onSendAgain={() => {}}
      onDiscard={() => {}}
      onRevert={onRevert}
      onRespond={onRespond}
    />
  );
  const { rerender } = render(panel(first));
  return {
    onRevert,
    onRespond,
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
const agent = (text: string): TranscriptItem => ({ kind: "agent_message", text });
const thinking = (plan: string, reasoningDuration: string): TranscriptItem => ({
  kind: "agent_message",
  text: "",
  reasoning: plan,
  reasoningDuration,
  plan,
});

beforeEach(aSecondLater);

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

      aSecondLater();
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
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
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

  describe("a turn of Antigravity", () => {
    const at = (minute: number) => `2026-01-01T10:0${minute}:00.000Z`;
    const ask = { ...user("Look around"), createdAt: at(1) };
    const read: TranscriptItem = { kind: "tool", category: "read", summary: "Read a.ts", createdAt: at(2) };
    const command: TranscriptItem = {
      kind: "command",
      command: "ls",
      output: "a.ts",
      status: "running",
      createdAt: at(3),
    };
    const headers = () =>
      [...document.querySelectorAll<HTMLElement>(".message-header")].filter((header) =>
        header.textContent?.includes("Antigravity"),
      );
    const dots = () => document.querySelector(".typing-indicator");
    const line = () => screen.queryByRole("region");

    it("has one header, above whatever comes first", () => {
      renderPanel({
        items: [ask, read, command, { ...agent("Done."), createdAt: at(4) }, user("Go on"), agent("Hello")],
      });

      expect(headers()).toHaveLength(2);
      const [first, second] = headers();
      expect(first.nextElementSibling).toHaveTextContent("Read a.ts");
      expect(first.querySelector("time")).toHaveAttribute("dateTime", at(2));
      expect(second.nextElementSibling).toHaveTextContent("Hello");
      expect(dots()).toBeNull();
    });

    it("says there what it does, and only later when it was", () => {
      const { update } = renderPanel({ items: [ask, read, command], wsRunning: true });

      const [header] = headers();
      expect(within(header).getByText("Thinking…")).toBeInTheDocument();
      expect(header.querySelector("time")).toBeNull();
      expect(dots()).not.toBeNull();
      // Nobody has to read the name twice.
      expect(line()).toBeNull();

      update({ items: [ask, read, command] });
      expect(headers()).toEqual([header]);
      expect(header.querySelector("time")).toHaveAttribute("dateTime", at(2));
      expect(dots()).toBeNull();
    });

    it("has a line of its own below a question until it begins", () => {
      const { update } = renderPanel({ items: [read, ask], wsRunning: true });
      expect(line()).toHaveAccessibleName("Antigravity: Thinking…");
      expect(line()!.previousElementSibling).toHaveTextContent("Look around");
      expect(within(headers()[0]).queryByText("Thinking…")).toBeNull();

      update({ items: [read, ask, command], wsRunning: true });
      expect(line()).toBeNull();
      expect(within(headers()[1]).getByText("Thinking…")).toBeInTheDocument();
    });

    it("has it below a message that is still on its way, too", () => {
      const request = { clientMessageId: "o1", text: "And then?", model: "m", plannerType: "conversational" as const };
      renderPanel({ items: [ask, agent("Done.")], wsRunning: true }, [{ request }]);

      expect(line()!.previousElementSibling).toHaveTextContent("Sending…And then?");
      expect(headers()).toHaveLength(2);
    });

    it("stays there when a message has failed to reach it", () => {
      const request = { clientMessageId: "o1", text: "And then?", model: "m", plannerType: "conversational" as const };
      renderPanel({ items: [ask, read], wsRunning: true }, [{ request, problem: "Not sent." }]);

      expect(line()).toBeNull();
      expect(within(headers()[0]).getByText("Thinking…")).toBeInTheDocument();
    });

    it("says what has ended it", () => {
      renderPanel({ items: [ask, command, { kind: "error", message: "Overloaded" }] });

      expect(screen.getByText("Overloaded")).toBeInTheDocument();
    });

    it("keeps a card open when it ends, and when older items load", async () => {
      const { update } = renderPanel({ items: [command], offset: 10, wsRunning: true });
      await userEvent.click(screen.getByRole("button", { name: "ls Running" }));
      const output = screen.getByText("a.ts");

      update({ items: [{ ...command, status: "done" }], offset: 10 });
      expect(screen.getByText("a.ts")).toBe(output);
      update({ items: [ask, read, { ...command, status: "done" }, agent("Done.")], offset: 8 });
      expect(screen.getByText("a.ts")).toBe(output);
    });
  });

  describe("implementation plan", () => {
    const steps = [
      user("Please implement this"),
      thinking("Look around.", "0.5s"),
      thinking("Inspect first, then patch the UI.", "1.2s"),
      { kind: "command", command: "ls" },
    ] satisfies TranscriptItem[];
    const plans = () => screen.getAllByRole("button", { name: /^Implementation plan/ });
    const isOpen = (plan: HTMLElement) => plan.getAttribute("aria-expanded") === "true";

    it("is open and stands at the end while the agent works", () => {
      renderPanel({ items: steps, wsRunning: true });

      const [older, live] = plans();
      expect(older).not.toHaveTextContent("Live");
      expect(isOpen(older)).toBe(false);
      expect(live).toHaveTextContent("Live");
      expect(isOpen(live)).toBe(true);
      expect(screen.getByText("ls").compareDocumentPosition(live)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    it("opens also when the page hears later that the agent works", () => {
      const { update } = renderPanel({ items: steps });
      expect(isOpen(plans()[1])).toBe(false);

      update({ items: steps, wsRunning: true });
      expect(isOpen(plans()[1])).toBe(true);
    });

    it("stays shut when the reader has shut it", async () => {
      const { update } = renderPanel({ items: steps, wsRunning: true });
      await userEvent.click(plans()[1]);

      update({ items: [...steps, { kind: "command", command: "pwd" }], wsRunning: true });
      expect(isOpen(plans()[1])).toBe(false);
    });

    it("keeps the plan pinned above the answer after the run ends", () => {
      const items = [
        user("Please implement this"),
        thinking("Inspect first, then patch the UI.", "1.2s"),
        { kind: "command", command: "ls" },
      ] satisfies TranscriptItem[];
      const { update } = renderPanel({ items, offset: 100, wsRunning: true });

      const finished = [...items, agent("Final answer.")];
      update({ items: finished, offset: 100 });
      expect(plans()[0]).toHaveTextContent("1.2s");
      expectPlanAboveAnswer();

      update({ items: [user("Earlier"), ...finished], offset: 99 });
      expect(screen.getByText("Earlier")).toBeInTheDocument();
      expectPlanAboveAnswer();
    });

    function expectPlanAboveAnswer() {
      const [plan, ...others] = plans();
      expect(others).toEqual([]);
      expect(isOpen(plan)).toBe(true);
      expect(plan.closest(".message")!.nextElementSibling).toHaveTextContent("Final answer.");
    }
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
