import { describe, expect, it } from "vitest";
import type { CommandItem, TranscriptItem } from "../contract";
import { itemsToMessages } from "../transforms/itemsToMessages";
import type { ChatEntry } from "../types";

const user = (text: string): TranscriptItem => ({ kind: "user_message", text });
const agent = (text: string): TranscriptItem => ({
  kind: "agent_message",
  text,
});
const command = (commandLine: string, commandId?: string): CommandItem => ({
  kind: "command",
  command: commandLine,
  commandId,
});
const output = (commandId: string, text: string): TranscriptItem => ({
  kind: "command_output",
  commandId,
  output: text,
});
const read = (file: string): TranscriptItem => ({
  kind: "tool",
  category: "read",
  summary: `Read \`${file}\``,
});
const error = (message: string): TranscriptItem => ({ kind: "error", message });

const toMessages = (...items: TranscriptItem[]) => itemsToMessages(items, 0);
const itemOf = (entry: ChatEntry) =>
  entry.role === "system" ? entry.item : undefined;
/** What stands on the page, in a few letters. */
const outline = (...items: TranscriptItem[]) =>
  toMessages(...items).map((entry) =>
    entry.role === "system" ? entry.item.kind : entry.content,
  );

describe("itemsToMessages", () => {
  it("returns no messages for no items", () => {
    expect(toMessages()).toEqual([]);
  });

  describe("user messages", () => {
    it("shows the text", () => {
      expect(toMessages({ kind: "user_message", text: "hello" })).toEqual([
        {
          role: "user",
          content: "hello",
          stepIndex: 0,
          attachments: undefined,
        },
      ]);
    });

    it.each(["", "Analyze this image"])(
      "shows attachments with the text %j",
      (text) => {
        const attachments = [{ mimeType: "image/png", data: "aW1n" }];
        const [message] = toMessages({
          kind: "user_message",
          text,
          attachments,
        });

        expect(message).toMatchObject({ content: text, attachments });
      },
    );

    it.each([
      { kind: "user_message", text: " \n" },
      { kind: "user_message", text: "", attachments: [] },
    ] satisfies TranscriptItem[])("leaves out %j", (item) => {
      expect(toMessages(item)).toEqual([]);
    });
  });

  describe("agent messages", () => {
    const reasoning = { reasoning: "Let me think", reasoningDuration: "2.5s" };

    it("shows the thoughts above the text", () => {
      const item: TranscriptItem = {
        ...reasoning,
        kind: "agent_message",
        text: "Done.",
      };

      expect(toMessages(item)).toEqual([
        { role: "system", stepIndex: 0, item },
        { role: "assistant", stepIndex: 0, content: "Done." },
      ]);
    });

    it("shows thoughts that have led to no text yet", () => {
      const item: TranscriptItem = {
        ...reasoning,
        kind: "agent_message",
        text: "",
      };

      expect(toMessages(item).map(itemOf)).toEqual([item]);
    });

    it("leaves out a message without text and thoughts", () => {
      expect(
        toMessages({ kind: "agent_message", text: "  ", reasoning: "" }),
      ).toEqual([]);
    });
  });

  describe("errors", () => {
    it("stand where a turn has ended", () => {
      expect(
        outline(user("q1"), error("Overloaded"), user("q2"), error("Again")),
      ).toEqual(["q1", "error", "q2", "error"]);
    });

    it("stand below the text that was written before", () => {
      const cut: TranscriptItem = {
        kind: "agent_message",
        text: "Half an ans",
        error: "Overloaded",
      };
      const [text, problem] = toMessages(cut);

      expect(text).toMatchObject({ content: "Half an ans" });
      expect(itemOf(problem)).toEqual(error("Overloaded"));
    });

    it.each([
      agent("Never mind."),
      { kind: "agent_message", text: "", reasoning: "Again, then" },
      read("a.ts"),
      command("ls"),
    ] satisfies TranscriptItem[])(
      "go away when the agent goes on with %j",
      (next) => {
        expect(outline(error("Overloaded"), next)).not.toContain("error");
      },
    );

    it("tell only the last one of several", () => {
      expect(
        toMessages(error("Overloaded"), error("Gave up")).map(itemOf),
      ).toEqual([error("Gave up")]);
    });
  });

  it.each([
    command("npm test"),
    { kind: "file_change", description: "edit file" },
    { kind: "subagent", action: "invoke", title: "Review", agents: [] },
    {
      kind: "approval",
      status: "waiting",
      request: {
        id: "a",
        kind: "tool",
        title: "Allow tool access:",
        options: [],
      },
    },
  ] satisfies TranscriptItem[])("passes a $kind on to its card", (item) => {
    expect(toMessages(item)).toEqual([{ role: "system", stepIndex: 0, item }]);
  });

  describe("command output", () => {
    it("goes to the earlier command and shows no message", () => {
      const messages = toMessages(
        command("ls -la", "cmd-42"),
        agent("Listing."),
        output("cmd-42", "file1.txt\nfile2.txt"),
      );

      expect(messages).toHaveLength(2);
      expect(itemOf(messages[0])).toEqual({
        ...command("ls -la", "cmd-42"),
        output: "file1.txt\nfile2.txt",
      });
    });

    it("replaces the output that came before", () => {
      const [message] = toMessages(
        { ...command("build", "cmd-1"), output: "partial" },
        output("cmd-1", "half"),
        output("cmd-1", "all of it"),
      );

      expect(itemOf(message)).toMatchObject({ output: "all of it" });
    });

    it("goes to the latest command when an ID was used twice", () => {
      const messages = toMessages(
        command("first", "cmd-1"),
        command("second", "cmd-1"),
        output("cmd-1", "done"),
      );

      expect(messages.map(itemOf)).toEqual([
        command("first", "cmd-1"),
        { ...command("second", "cmd-1"), output: "done" },
      ]);
    });

    it("is dropped when its command is not in the window", () => {
      expect(
        toMessages(command("ls"), output("orphan-id", "output")),
      ).toHaveLength(1);
    });

    it("does not change the loaded items", () => {
      const item = command("ls", "cmd-1");
      toMessages(item, output("cmd-1", "file1.txt"));

      expect(item).toEqual(command("ls", "cmd-1"));
    });
  });

  describe("tools", () => {
    it("share a card with their neighbors, in their order", () => {
      expect(toMessages(read("a.ts"), read("b.ts"))).toEqual([
        {
          role: "system",
          stepIndex: 0,
          item: { kind: "tools", calls: [read("a.ts"), read("b.ts")] },
        },
      ]);
    });

    it("share it across items that show nothing", () => {
      expect(
        outline(
          command("ls", "cmd-1"),
          read("a.ts"),
          { kind: "hidden" },
          output("cmd-1", "file1.txt"),
          agent(""),
          read("b.ts"),
        ),
      ).toEqual(["command", "tools"]);
    });

    it.each([command("ls"), user("hello"), agent("hello")])(
      "have a card each around a $kind",
      (item) => {
        expect(toMessages(read("a.ts"), item, read("b.ts"))).toHaveLength(3);
      },
    );
  });

  it("numbers messages by their place in the whole transcript", () => {
    const messages = itemsToMessages(
      [user("q1"), { kind: "hidden" }, agent("a1"), user("q2")],
      150,
    );

    expect(messages.map(({ stepIndex }) => stepIndex)).toEqual([150, 152, 153]);
  });

  it("passes on when something was said or done", () => {
    const createdAt = "2026-01-01T10:00:00.000Z";
    const messages = toMessages(
      { ...user("q1"), createdAt },
      { ...read("a.ts"), createdAt },
      { ...agent("a1"), createdAt },
    );

    expect(messages.map((entry) => entry.createdAt)).toEqual(
      Array(3).fill(createdAt),
    );
  });

  it("ignores kinds it does not know", () => {
    const future = { kind: "hologram" } as unknown as TranscriptItem;

    expect(toMessages(future)).toEqual([]);
  });
});
