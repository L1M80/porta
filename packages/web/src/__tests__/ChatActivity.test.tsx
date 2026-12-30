import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChatActivity } from "../components/ChatActivity";
import type { TranscriptItem } from "../contract";
import { offered } from "../test/select";
import { toTurns } from "../transforms/chatTurns";
import { itemsToMessages } from "../transforms/itemsToMessages";

interface Chat {
  items: TranscriptItem[];
  offset?: number;
  hasMore?: boolean;
  isRunning?: boolean;
}

/** Shows the last turn of a chat. `update` shows what has become of it. */
function renderActivity(first: Chat) {
  const onShowTurn = vi.fn();
  const activity = ({ items, offset = 0, hasMore = false, isRunning }: Chat) => {
    const turns = toTurns(itemsToMessages(items, offset), hasMore);
    const turn = turns.at(-1)!;
    return (
      <ChatActivity
        turns={turns}
        turn={turn}
        id="10"
        onShowTurn={onShowTurn}
        live={isRunning ? turn : undefined}
        state={isRunning ? "Thinking…" : undefined}
        isRunning={!!isRunning}
        loadOlder={async () => 0}
      />
    );
  };
  const { rerender } = render(activity(first));
  return { onShowTurn, update: (next: Chat) => rerender(activity(next)) };
}

const user = (text: string): TranscriptItem => ({ kind: "user_message", text });
const agent = (text: string): TranscriptItem => ({ kind: "agent_message", text });
const thinking = (plan: string, reasoningDuration: string): TranscriptItem => ({
  kind: "agent_message",
  text: "",
  reasoning: plan,
  reasoningDuration,
  plan,
});
const ran = (command: string): TranscriptItem => ({ kind: "command", command });

describe("ChatActivity", () => {
  it("shows everything that happened in a turn", async () => {
    renderActivity({
      items: [
        user("Hello"),
        ran("whoami"),
        user("Fix the cache"),
        { kind: "command", command: "ls", cwd: "/work", output: "a.ts" },
        { kind: "tool", category: "read", summary: "Read a.ts" },
        {
          kind: "file_change",
          description: "Edited a.ts",
          path: "/work/a.ts",
          diff: [{ type: "add", text: "const cache = 1;" }],
        },
        {
          kind: "subagent",
          action: "invoke",
          title: "Scout",
          agents: [
            {
              role: "Scout",
              typeName: "explorer",
              details: [{ label: "Prompt", text: "Find the store." }],
            },
          ],
        },
        {
          kind: "approval",
          status: "done",
          request: {
            id: "web-1",
            kind: "tool",
            title: "Allow web access to:",
            subject: "example.com",
            options: [],
          },
        },
        agent("Done."),
        { kind: "error", message: "Overloaded" },
      ],
    });
    expect(screen.queryByText("whoami")).toBeNull();
    expect(screen.getByRole("combobox")).toHaveTextContent("Fix the cache");
    expect(screen.getByText("Antigravity · 5 steps")).toBeInTheDocument();
    for (const text of ["/work", "Read a.ts", "example.com", "Overloaded"])
      expect(screen.getByText(text)).toBeInTheDocument();
    await userEvent.click(screen.getByTitle("Toggle output"));
    await userEvent.click(screen.getByTitle("Toggle diff"));
    await userEvent.click(screen.getByTitle("Toggle subagent details"));
    for (const text of ["const cache = 1;", "Find the store.", "Done."])
      expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("leaves the answer to a request to the conversation", () => {
    renderActivity({
      items: [
        user("Go"),
        {
          kind: "command",
          status: "waiting",
          command: "npm test",
          approval: {
            id: "command-1",
            kind: "command",
            title: "Run this command?",
            subject: "npm test",
            options: [{ id: "allow", intent: "allow", label: "Allow" }],
          },
        },
      ],
    });
    expect(document.querySelector(".info-card-text")).toHaveTextContent(
      "Waiting for you: Run this command? npm test",
    );
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  });

  it("offers the other turns with something to see, the newest first", async () => {
    const { onShowTurn } = renderActivity({
      items: [
        ran("ls"),
        user("Hello"),
        agent("Hi"),
        {
          kind: "user_message",
          text: "",
          attachments: [{ mimeType: "image/png", data: "aW1n" }],
        },
        ran("pwd"),
        ran("whoami"),
        user("And now?"),
      ],
      offset: 100,
      hasMore: true,
      isRunning: true,
    });
    expect(screen.getByText("Antigravity · Thinking…")).toBeInTheDocument();
    expect(screen.getByText("No steps yet.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("combobox", { name: "Turn" }));
    expect(offered()).toEqual([
      "And now?Thinking…",
      "Picture2 steps",
      "Earlier turn1+ steps",
    ]);
    await userEvent.click(screen.getAllByRole("option")[1]);
    expect(onShowTurn).toHaveBeenCalledOnce();
    expect(onShowTurn.mock.lastCall![0]).toMatchObject({ start: 103 });
  });

  it("says so when a turn ends without a step", async () => {
    const items = [user("Hello")];
    const { update } = renderActivity({ items, isRunning: true });
    expect(screen.getByText("No steps yet.")).toBeInTheDocument();
    update({ items });
    expect(screen.getByText("No steps.")).toBeInTheDocument();

    // A simple answer is not a step, and nobody was asked for anything.
    update({ items: [...items, agent("Hi")] });
    expect(screen.getByText("Hi")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("combobox", { name: "Turn" }));
    expect(offered()).toEqual(["Hello"]);
  });

  it("keeps a card open when the turn ends, and when older items load", async () => {
    const command = {
      kind: "command",
      command: "ls",
      output: "a.ts",
      status: "running",
    } satisfies TranscriptItem;
    const { update } = renderActivity({
      items: [command],
      offset: 10,
      hasMore: true,
      isRunning: true,
    });
    await userEvent.click(screen.getByTitle("Toggle output"));
    const output = screen.getByText("a.ts");

    const done = { ...command, status: "done" } satisfies TranscriptItem;
    update({ items: [done], offset: 10, hasMore: true });
    expect(screen.getByText("a.ts")).toBe(output);
    update({
      items: [user("Look around"), agent("I will."), done, agent("Done.")],
      offset: 8,
    });
    expect(screen.getByText("I will.")).toBeInTheDocument();
    expect(screen.getByText("a.ts")).toBe(output);

    // Now it has company, and the others fold around it.
    update({
      items: [user("Look around"), ran("cd"), done, ran("pwd"), agent("Done.")],
      offset: 8,
    });
    expect(screen.getByText("3 commands")).toBeInTheDocument();
  });

  describe("implementation plan", () => {
    const steps = [
      user("Please implement this"),
      thinking("Look around.", "0.5s"),
      thinking("Inspect first, then patch the UI.", "1.2s"),
      ran("ls"),
    ];
    const plans = () => [
      ...document.querySelectorAll<HTMLDetailsElement>(
        ".implementation-plan-block",
      ),
    ];

    it("stands in the message of the agent", () => {
      renderActivity({
        items: [
          {
            ...thinking("Inspect the current chat UI.", "3.4s"),
            text: "I will make the change.",
          } as TranscriptItem,
        ],
      });

      const [plan] = plans();
      expect(plan.querySelector("summary")).toHaveTextContent(
        "Implementation plan3.4sView",
      );
      expect(plan).toHaveTextContent("Inspect the current chat UI.");
      expect(plan.closest(".message")).toHaveTextContent(
        "I will make the change.",
      );
    });

    it("is open and stands at the end while the agent works", () => {
      renderActivity({ items: steps, isRunning: true });

      const [older, live] = plans();
      expect(older).not.toHaveTextContent("Live");
      expect(older.open).toBe(false);
      expect(live).toHaveTextContent("Live implementation plan");
      expect(live).toHaveTextContent("Hide");
      expect(live.open).toBe(true);
      expect(screen.getByText("ls").compareDocumentPosition(live)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    it("opens also when the page hears later that the agent works", () => {
      const { update } = renderActivity({ items: steps });
      expect(plans()[1].open).toBe(false);

      update({ items: steps, isRunning: true });
      expect(plans()[1].open).toBe(true);
    });

    it("stays shut when the reader has shut it", async () => {
      const { update } = renderActivity({ items: steps, isRunning: true });
      await userEvent.click(plans()[1].querySelector("summary")!);

      update({ items: [...steps, ran("pwd")], isRunning: true });
      expect(plans()[1].open).toBe(false);
    });

    it("keeps the plan pinned above the answer after the run ends", () => {
      const items = [
        thinking("Inspect first, then patch the UI.", "1.2s"),
        ran("ls"),
      ];
      const { update } = renderActivity({
        items,
        offset: 100,
        hasMore: true,
        isRunning: true,
      });

      const finished = [...items, agent("Final answer.")];
      update({ items: finished, offset: 100, hasMore: true });
      expect(plans()[0]).toHaveTextContent("1.2s");
      expect(plans()[0]).not.toHaveTextContent("Live");
      expectPlanAboveAnswer();

      const earlier = [user("Please implement this"), agent("Earlier")];
      update({ items: [...earlier, ...finished], offset: 98 });
      expect(screen.getByText("Earlier")).toBeInTheDocument();
      expectPlanAboveAnswer();
    });

    function expectPlanAboveAnswer() {
      const [plan, ...others] = plans();
      expect(others).toEqual([]);
      expect(plan.open).toBe(true);
      const message = plan.closest(".message")!;
      expect(message).toHaveClass("pinned-implementation-plan-message");
      expect(message.nextElementSibling).toHaveTextContent("Final answer.");
    }
  });
});
