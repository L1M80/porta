import { describe, expect, it } from "vitest";
import type { Message } from "../contract";
import { agent, at, message } from "../test/threads";
import { suggestRecipients } from "../transforms/recipients";

const agents = [agent("codex"), agent("claude")];
const from = (authorId: string, to: string[] = [], minute = 1) =>
  message(authorId, minute, { authorId, to });
/** Somebody has invited it five minutes after everything else. */
const withReviewer = [...agents, agent("reviewer", { joinedAt: at(6) })];

describe("suggestRecipients", () => {
  it("prefers a mention to everything else", () => {
    const asked = [from("human", ["codex"])];
    expect(
      suggestRecipients("@Claude look", withReviewer, asked, {
        repliedTo: from("codex"),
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
    const more = { repliedTo: from("claude") };
    expect(suggestRecipients("Why?", withReviewer, [], more)).toEqual([
      "claude",
    ]);
  });

  const elsewhere = { native: { participantId: "codex", turnId: "t1" } };
  it.each<[string, Message[], string]>([
    ["nobody has written since", [], "reviewer"],
    ["only an agent has", [from("codex", ["claude"], 7)], "reviewer"],
    [
      "the human has, but not in Porta",
      [{ ...from("human", ["codex"], 7), ...elsewhere }],
      "reviewer",
    ],
    ["the human has asked another", [from("human", ["claude"], 7)], "claude"],
  ])("after an invitation, when %s", (_, later, expected) => {
    const messages = [from("human", ["codex"]), ...later];
    const more = { repliedTo: from("human") };
    expect(suggestRecipients("Hi", withReviewer, messages, more)).toEqual([
      expected,
    ]);
  });

  it("keeps the newest invitation and next request in event order across clock changes", () => {
    const team = [
      ...agents,
      agent("earlier", { joinedAt: at(8), joinedSeq: 4 }),
      agent("later", { joinedAt: at(1), joinedSeq: 5 }),
    ];
    const before = from("human", ["codex", "claude"], 3);
    expect(suggestRecipients("Hi", team, [before])).toEqual(["later"]);
    const after = from("human", ["claude"], 6);
    expect(suggestRecipients("Hi", team, [before, after])).toEqual(["claude"]);
  });

  it("takes the agent that was invited last", () => {
    const back = agent("codex", { joinedAt: at(7) });
    const all = [back, ...withReviewer.slice(1)];
    expect(suggestRecipients("Hi", all, [])).toEqual(["codex"]);
  });

  it("does not take an agent for new when the human wrote before what is loaded", () => {
    const talk = [from("codex", ["reviewer"], 8), from("reviewer", [], 9)];
    expect(suggestRecipients("Hi", withReviewer, talk)).toEqual(["codex"]);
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
    const suggest = (text: string, more = {}) =>
      suggestRecipients(text, withReviewer, asked, {
        openSince: at(7),
        ...more,
      });
    expect(suggest("Any ideas?")).toEqual([]);
    expect(suggest("@claude any ideas?")).toEqual(["claude"]);
    expect(suggest("Why?", { repliedTo: from("claude") })).toEqual(["claude"]);
    expect(suggest("Why?", { repliedTo: from("human") })).toEqual([]);
    // It has joined them later.
    expect(suggest("Hi", { openSince: at(5) })).toEqual(["reviewer"]);
  });

  it("starts with the first agent", () => {
    expect(suggestRecipients("Hi", agents, [])).toEqual(["codex"]);
    expect(suggestRecipients("Hi", [], [])).toEqual([]);
  });
});
