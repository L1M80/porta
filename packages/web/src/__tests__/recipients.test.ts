import { describe, expect, it } from "vitest";
import { agent, message } from "../test/threads";
import { suggestRecipients } from "../transforms/recipients";

const agents = [agent("codex"), agent("claude")];
const from = (authorId: string, to: string[] = []) =>
  message(authorId, 1, { authorId, to });

describe("suggestRecipients", () => {
  it("prefers a mention to everything else", () => {
    const asked = [from("human", ["codex"])];
    expect(
      suggestRecipients("@Claude look", agents, asked, {
        repliedTo: from("codex"),
        invited: "reviewer",
      }),
    ).toEqual(["claude"]);
    expect(suggestRecipients("@claude @codex", agents, [])).toEqual([
      "codex",
      "claude",
    ]);
  });

  it("does not take a quote or code for a mention", () => {
    for (const elsewhere of [
      "> @claude please update it",
      "Run `npx @claude` for that.",
      "```\n@claude\n```",
    ]) {
      const text = `@codex explain this log\n${elsewhere}`;
      expect(suggestRecipients(text, agents, [])).toEqual(["codex"]);
      expect(
        suggestRecipients(elsewhere, agents, [from("human", ["codex"])]),
      ).toEqual(["codex"]);
    }
  });

  it("follows a reply to an agent", () => {
    const more = { repliedTo: from("claude"), invited: "reviewer" };
    expect(suggestRecipients("Why?", agents, [], more)).toEqual(["claude"]);
  });

  it("expects that the next message is for an agent that was just invited", () => {
    const asked = [from("human", ["codex"])];
    const more = { repliedTo: from("human"), invited: "reviewer" };
    expect(suggestRecipients("Hi", agents, asked, more)).toEqual(["reviewer"]);
  });

  it("stays with the agents that were asked last", () => {
    const messages = [
      from("human", ["claude"]),
      from("claude", ["codex"]),
      from("human", ["gone"]),
    ];
    expect(suggestRecipients("And now?", agents, messages)).toEqual(["claude"]);
  });

  it("leaves it open where any agent can answer, unless one is meant", () => {
    const asked = [from("human", ["codex"])];
    const isOpen = true;
    const suggest = (text: string, more = {}) =>
      suggestRecipients(text, agents, asked, { isOpen, ...more });
    expect(suggest("Any ideas?")).toEqual([]);
    expect(suggest("@claude any ideas?")).toEqual(["claude"]);
    expect(suggest("Why?", { repliedTo: from("claude") })).toEqual(["claude"]);
    expect(suggest("Why?", { repliedTo: from("human") })).toEqual([]);
    expect(suggest("Hi", { invited: "reviewer" })).toEqual(["reviewer"]);
  });

  it("starts with the first agent", () => {
    expect(suggestRecipients("Hi", agents, [])).toEqual(["codex"]);
    expect(suggestRecipients("Hi", [], [])).toEqual([]);
  });
});
