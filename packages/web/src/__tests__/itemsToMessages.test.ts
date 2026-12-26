import { describe, expect, it } from "vitest";
import { itemsToMessages } from "../transforms/itemsToMessages";
import type { CommandItem, TranscriptItem } from "../contract";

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
  summary: `Viewed **${file}**`,
});
const search: TranscriptItem = {
  kind: "tool",
  category: "search",
  summary: "Find `*.ts` — 2 results",
};

const toMessages = (...items: TranscriptItem[]) => itemsToMessages(items, 0);

describe("itemsToMessages", () => {
  it("returns no messages for no items", () => {
    expect(toMessages()).toEqual([]);
  });

  describe("user messages", () => {
    it("shows the text and keeps the client's ID", () => {
      expect(
        toMessages({
          kind: "user_message",
          text: "hello",
          clientMessageId: "opt-123",
        }),
      ).toEqual([
        {
          role: "user",
          content: "hello",
          stepIndex: 0,
          attachments: undefined,
          optimisticId: "opt-123",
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
    it("shows the answer with its reasoning", () => {
      const [message] = toMessages({
        kind: "agent_message",
        text: "response text",
        reasoning: "reasoning text",
        reasoningDuration: "2.5s",
      });

      expect(message).toMatchObject({
        role: "assistant",
        content: "response text",
        thinking: "reasoning text",
        thinkingDuration: "2.5s",
      });
    });

    it("shows reasoning that has no answer yet", () => {
      const [message] = toMessages({
        kind: "agent_message",
        text: "",
        reasoning: "let me think",
      });

      expect(message).toMatchObject({ content: "", thinking: "let me think" });
    });

    it("leaves out a message without text and reasoning", () => {
      expect(
        toMessages({ kind: "agent_message", text: "  ", reasoning: "" }),
      ).toEqual([]);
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
    expect(toMessages(item)).toEqual([
      { role: "system", content: "", stepIndex: 0, item },
    ]);
  });

  describe("command output", () => {
    it("goes to the earlier command and shows no message", () => {
      const messages = toMessages(
        command("ls -la", "cmd-42"),
        agent("Listing."),
        output("cmd-42", "file1.txt\nfile2.txt"),
      );

      expect(messages).toHaveLength(2);
      expect(messages[0].item).toEqual({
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

      expect(message.item).toMatchObject({ output: "all of it" });
    });

    it("goes to the latest command when an ID was used twice", () => {
      const messages = toMessages(
        command("first", "cmd-1"),
        command("second", "cmd-1"),
        output("cmd-1", "done"),
      );

      expect(messages.map(({ item }) => item)).toEqual([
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

  describe("tool lines", () => {
    it("joins neighbors under the icon of the first", () => {
      expect(toMessages(search, read("a.ts"), read("b.ts"))).toEqual([
        {
          role: "system",
          content: "Find `*.ts` — 2 results\nViewed **a.ts**\nViewed **b.ts**",
          stepIndex: 0,
          icon: "search",
        },
      ]);
    });

    it("joins them across items that show nothing", () => {
      const messages = toMessages(
        command("ls", "cmd-1"),
        read("a.ts"),
        { kind: "hidden" },
        output("cmd-1", "file1.txt"),
        agent(""),
        read("b.ts"),
      );

      expect(messages.map(({ content }) => content)).toEqual([
        "",
        "Viewed **a.ts**\nViewed **b.ts**",
      ]);
    });

    it.each([command("ls"), user("hello"), agent("hello")])(
      "keeps them apart around a $kind",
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

  it("ignores kinds it does not know", () => {
    const future = { kind: "hologram" } as unknown as TranscriptItem;

    expect(toMessages(future)).toEqual([]);
  });

  it("handles a realistic conversation", () => {
    const messages = toMessages(
      user("What files are in this directory?"),
      {
        kind: "agent_message",
        text: "Let me check.",
        reasoning: "I should list the directory",
      },
      command("ls -la", "cmd-1"),
      output("cmd-1", "total 32"),
      agent("Here are the files in this directory."),
    );

    expect(messages.map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "system",
      "assistant",
    ]);
    expect(messages[2].item).toMatchObject({ output: "total 32" });
  });
});
