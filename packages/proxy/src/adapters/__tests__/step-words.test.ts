import { describe, expect, it } from "vitest";
import {
  code,
  fileName,
  plain,
  subagentTitle,
  toolLine,
} from "../step-words.js";

describe("code", () => {
  it.each([
    ["npm test", "`npm test`"],
    ["a\n\t**b**", "`a **b**`"],
    ["a`b", "`` a`b ``"],
    ["``", "``` `` ```"],
    ["", "` `"],
  ])("shows %j as it is", (text, markdown) => {
    expect(code(text)).toBe(markdown);
  });

  it("leaves nothing out", () => {
    expect(code("x".repeat(300))).toBe(`\`${"x".repeat(300)}\``);
  });
});

it("keeps characters from getting a meaning in Markdown", () => {
  const all = "a !\"#$%&'()*+,-./0:;<=>?@A[\\]^_`a{|}~ é日";
  const shown = plain(all);
  expect(shown.replace(/\\(.)/g, "$1")).toBe(all);
  expect(shown).toMatch(/^(\\[^\p{L}\p{N}\s]|[\p{L}\p{N}\s])+$/u);
});

describe("the name of a file", () => {
  it.each([
    ["/work/porta/a.ts", "a\\.ts"],
    ["/work/porta/", "porta"],
    ["file:///work/my%20notes.md", "my notes\\.md"],
    ["C:\\work\\porta\\a.ts", "a\\.ts"],
    ["file:///c%3A/work/a.ts", "a\\.ts"],
    ["a.ts", "a\\.ts"],
    ["/work/__init__.py", "\\_\\_init\\_\\_\\.py"],
    ["", "unknown"],
  ])("of %s is %s", (path, name) => {
    expect(fileName(path)).toBe(`**${name}**`);
  });
});

describe("a line for a tool", () => {
  it.each([
    [toolLine.read("/a"), "Viewed **a**"],
    [toolLine.read("/a", 5), "Viewed **a** #L5-"],
    [toolLine.read("/a", 1, 9), "Viewed **a** #L1-9"],
    [toolLine.list("/work/src"), "Listed **src\\/**"],
    [toolLine.list("/work/src", 1), "Listed **src\\/** — 1 item"],
    [toolLine.list("/", 0), "Listed **\\/** — 0 items"],
    [toolLine.search("x"), "Searched `x`"],
    [
      toolLine.search("x", { place: "/work/src", found: 1 }),
      "Searched `x` in **src** — 1 result",
    ],
    [
      toolLine.findFiles("*.ts", { found: 1200 }),
      "Find `*.ts` — 1,200 results",
    ],
    [toolLine.searchWeb(), "Searched the web"],
    [toolLine.use("add_note", "tracker"), "Used `add_note` from `tracker`"],
  ])("%j says %s", ({ summary }, words) => {
    expect(summary).toBe(words);
  });
});

it("counts the subagents that begin", () => {
  expect([0, 1, 3].map(subagentTitle.invoke)).toEqual([
    "0 Subagents Invoked",
    "Subagent Invoked",
    "3 Subagents Invoked",
  ]);
});
