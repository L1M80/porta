import { describe, expect, it } from "vitest";
import { code, nameOf, subagentTitle, toolLine } from "../step-words.js";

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

  it("shortens a long text", () => {
    expect(code("x".repeat(300))).toBe(`\`${"x".repeat(199)}…\``);
  });
});

describe("the name of a file or folder", () => {
  it.each([
    ["/work/porta/a.ts", "a.ts"],
    ["/work/porta/", "porta"],
    ["file:///work/my%20notes.md", "my notes.md"],
    ["C:\\work\\porta\\a.ts", "a.ts"],
    ["file:///c%3A/work/a.ts", "a.ts"],
    ["a.ts", "a.ts"],
    ["/", "/"],
  ])("of %s is %s", (path, name) => {
    expect(nameOf(path)).toBe(`\`${name}\``);
  });
});

describe("a line for a tool", () => {
  it.each([
    [toolLine.read("/a.ts"), "Read `a.ts`"],
    [toolLine.read("/a.ts", 5), "Read `a.ts`, from line 5"],
    [toolLine.read("/a.ts", 1, 9), "Read `a.ts`, lines 1 to 9"],
    [toolLine.search("x"), "Searched for `x`"],
    [
      toolLine.findFiles("*.ts", { place: "/work/src", found: 1200 }),
      "Looked for files like `*.ts` in `src` — 1,200 results",
    ],
    [toolLine.searchWeb(), "Searched the web"],
    [toolLine.use("add_note", "tracker"), "Used `add_note` from `tracker`"],
  ])("%j says %s", ({ summary }, words) => {
    expect(summary).toBe(words);
  });
});

it("counts subagents", () => {
  expect([0, 1, 3].map(subagentTitle.stopped)).toEqual([
    "Stopped a subagent",
    "Stopped a subagent",
    "Stopped 3 subagents",
  ]);
});
