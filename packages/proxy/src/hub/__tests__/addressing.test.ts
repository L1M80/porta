import { describe, expect, it } from "vitest";
import type { Message, Participant } from "../../contract/index.js";
import {
  findMentions,
  findQuotedMessage,
  mentionBefore,
} from "../addressing.js";

const participant = (handle: string): Participant => ({
  id: handle,
  kind: "agent",
  name: handle,
  handle,
  joinedAt: "",
});

const message = (id: string, text: string): Message => ({
  id,
  seq: 1,
  authorId: "human",
  text,
  createdAt: "",
  to: [],
  audience: [],
  status: "complete",
});

describe("findMentions", () => {
  const everyone = ["codex", "claude", "claude-2"].map(participant);
  const mentioned = (text: string) =>
    findMentions(text, everyone).map(({ id }) => id);

  it.each([
    ["@codex please look", ["codex"]],
    ["(@codex), and @Claude: look", ["codex", "claude"]],
    ["@claude-2 not the first one", ["claude-2"]],
    ["@codex @codex", ["codex"]],
    ["Codexさん、@codex に聞いてください", ["codex"]],
    ["@codex- typo", ["codex"]],
  ])("finds the agents in %j", (text, expected) => {
    expect(mentioned(text)).toEqual(expected);
  });

  it.each([
    ["mail codex@codex.example"],
    ["see https://example.com/@codex"],
    ["install `@codex` first"],
    ["```sh\nnpm i @codex\n```"],
    ["```\n@codex in a block that never ends"],
    ["> @codex said so"],
    ["@codexical is something else"],
    ["@you"],
  ])("finds nobody in %j", (text) => {
    expect(mentioned(text)).toEqual([]);
  });

  it("treats a formatted participant handle in an agent's prose like a plain mention", () => {
    const text =
      "### 2. `@Codex` への質問\n\n@claude にも `@codex` と `@Claude-2` にも聞きたい。";
    expect(findMentions(text, everyone, "agent").map((p) => p.id)).toEqual([
      "codex",
      "claude",
      "claude-2",
    ]);
    expect(mentioned(text)).toEqual(["claude"]);
  });

  it.each([
    "`npm i @codex` or `@codex/package`",
    "Use `` `@codex` `` to spell the literal markup.",
    "Code: ```one `@codex` and ``@claude`` end```",
    "```md\n`@codex`\n```",
    "~~~\n`@codex`",
    "  > `@codex` please check",
    "Example: `@codex`",
    "例：`@codex`。",
    "`@codexical` and `@you`",
  ])("keeps literals out of agent recipients in %j", (text) => {
    expect(findMentions(text, everyone, "agent")).toEqual([]);
  });

  it("resumes addressing after a longer code span with unmatched inner backticks", () => {
    const text =
      "Syntax: ``a `@claude` and a spare ` here``. `@codex`, check it.";
    expect(findMentions(text, everyone, "agent")).toEqual([everyone[0]]);
  });

  it("keeps questions in a new paragraph after an unmatched backtick", () => {
    const text = "Literal: `\n\n`@codex` please check.";
    expect(findMentions(text, everyone, "agent")).toEqual([everyone[0]]);
  });

  // The whole server waits for this. With more work for each further
  // character, it would run into the timeout.
  it.each(["`", "\n", "\r\n"])(
    "gets to the end of a long row of %j",
    (piece) => {
      const row = piece.repeat(150_000 / piece.length);
      expect(mentioned(`@codex\n${row}`)).toEqual(["codex"]);
      expect(findMentions("`@codex`\n" + row, everyone, "agent")).toEqual([
        everyone[0],
      ]);
    },
  );
});

describe("mentionBefore", () => {
  it.each([
    ["@", ""],
    ["聞いて、@Co", "co"],
    ["@codex and @claude-", "claude-"],
    ["`@one` then @two", "two"],
    ["~~~\n@codex\n~~~\n@c", "c"],
  ])("offers a completion for %j", (prefix, query) => {
    expect(mentionBefore(prefix)).toBe(query);
  });

  it.each([
    "dev@co",
    "https://host/@co",
    "@@co",
    "@co ",
    "@co.",
    "  > @co",
    "`npm i @co",
    "```ts\n@co",
    "@co\n~~~\n@co",
  ])("leaves %j alone", (prefix) => {
    expect(mentionBefore(prefix)).toBeUndefined();
  });
});

describe("findQuotedMessage", () => {
  const messages = [
    message("1", "The **cache** must be write-through.\nIt is simple."),
    message("2", "The lock is held too long."),
    message("3", "I agree: the lock is held too long."),
  ];
  const quoted = (text: string) => findQuotedMessage(text, messages);

  it("finds the message, whatever the formatting and line breaks", () => {
    expect(
      quoted("> The cache must be\n> write-through. It is simple.\n\nNo."),
    ).toEqual({
      messageId: "1",
      quote: "The cache must be\nwrite-through. It is simple.",
    });
  });

  it("prefers the newest match", () => {
    expect(quoted("> the lock is held too long\n\nNo.")?.messageId).toBe("3");
  });

  it("accepts a quote that was cut off", () => {
    expect(quoted("> The cache must be...\n\nNo.")?.messageId).toBe("1");
  });

  it.each([
    ["No quote at all."],
    ["First my view.\n\n> The lock is held too long."],
    ["> the lock\n\nToo short to mean one message."],
    ["> Something nobody has written here\n\nHm."],
  ])("finds nothing in %j", (text) => {
    expect(quoted(text)).toBeUndefined();
  });
});
