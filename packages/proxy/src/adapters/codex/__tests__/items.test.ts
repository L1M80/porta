import { describe, expect, it } from "vitest";
import { toActivity } from "../items.js";
import type { ThreadItem } from "../protocol.js";

const activityOf = (item: object, done = true) =>
  toActivity({ id: "i1", ...item } as ThreadItem, done).map(
    (entry) => entry.item,
  );

const command = {
  type: "commandExecution",
  command: "/bin/bash -lc 'npm test'",
  cwd: "/work/porta",
  status: "completed",
  aggregatedOutput: "ok\n",
  exitCode: 0,
};

describe("a command", () => {
  it.each([
    ["/bin/bash -lc 'git status'", "git status"],
    ["/usr/bin/zsh -lc ls", "ls"],
    [`/bin/bash -lc "echo \\"\\$HOME\\" it's"`, `echo "$HOME" it's`],
    [`/bin/bash -lc 'echo '"'"'hi'"'"' there'`, "echo 'hi' there"],
    [
      "/bin/bash -lc 'ls' && rm notes.txt",
      "/bin/bash -lc 'ls' && rm notes.txt",
    ],
    ["npm test", "npm test"],
  ])("%s is shown as %s", (text, shown) => {
    expect(activityOf({ ...command, command: text })).toMatchObject([
      { command: shown },
    ]);
  });

  it.each([
    ["inProgress", "running"],
    ["completed", "done"],
    ["failed", "failed"],
    ["declined", "canceled"],
  ])("with status %s is %s", (status, shown) => {
    expect(activityOf({ ...command, status })).toMatchObject([
      { status: shown },
    ]);
  });

  it("keeps the start and the end of a long output, and says what is missing", () => {
    const output = `first${"x".repeat(50_000)}last`;
    const [item] = activityOf({ ...command, aggregatedOutput: output });
    const shown = item.kind === "command" ? item.output! : "";
    expect(shown.length).toBeLessThan(20_100);
    expect(shown).toMatch(
      /^first[^]*\n\[Porta left out 30,009 characters\]\n[^]*last$/,
    );
  });
});

describe("a file change", () => {
  const change = (changes: object[]) =>
    activityOf({ type: "fileChange", status: "completed", changes });

  it("becomes one item per file", () => {
    const items = change([
      { path: "/work/porta/new.ts", kind: { type: "add" }, diff: "one\ntwo\n" },
      { path: "/work/porta/old.ts", kind: { type: "delete" }, diff: "gone\n" },
    ]);
    expect(items).toEqual([
      {
        kind: "file_change",
        operation: "create",
        description: "Created",
        path: "/work/porta/new.ts",
        status: "done",
        diff: [
          { type: "add", text: "one" },
          { type: "add", text: "two" },
        ],
      },
      {
        kind: "file_change",
        operation: "delete",
        description: "Deleted",
        path: "/work/porta/old.ts",
        status: "done",
        diff: [{ type: "remove", text: "gone" }],
      },
    ]);
  });

  it("shows hunks, and where a file came from", () => {
    const [item] = change([
      {
        path: "/work/porta/a.ts",
        kind: { type: "update", move_path: "/work/porta/b.ts" },
        diff: "@@ -1,2 +1,2 @@\n one\n-two\n+three\n\\ No newline at end of file\n\nMoved to: /work/porta/b.ts",
      },
    ]);
    expect(item).toMatchObject({
      operation: "move",
      path: "/work/porta/b.ts",
      description: "Moved from /work/porta/a.ts",
      diff: [
        { type: "hunk", text: "-1,2 +1,2" },
        { type: "context", text: "one" },
        { type: "remove", text: "two" },
        { type: "add", text: "three" },
      ],
    });
  });

  it("says how many lines of a long diff are missing", () => {
    const diff = `${"0123456789".repeat(10)}\n`.repeat(300);
    const [item] = change([
      { path: "/work/porta/a.txt", kind: { type: "add" }, diff },
    ]);
    const lines = item.kind === "file_change" ? item.diff! : [];
    expect(lines).toHaveLength(199);
    expect(lines.at(-1)).toEqual({
      type: "hunk",
      text: " Porta left out 102 lines",
    });
  });
});

describe("other work", () => {
  it.each([
    [
      "an MCP tool",
      {
        type: "mcpToolCall",
        server: "notes",
        tool: "read_note",
        status: "failed",
      },
      {
        kind: "tool",
        category: "other",
        summary: "Used `read_note` from `notes`",
        status: "failed",
      },
    ],
    [
      "a web search",
      { type: "webSearch", query: "node `ws` limits", action: null },
      {
        kind: "tool",
        category: "web",
        summary: "Searched the web for `` node `ws` limits ``",
        status: "done",
      },
    ],
    [
      "an opened page",
      {
        type: "webSearch",
        query: "",
        action: { type: "openPage", url: "https://example.com/" },
      },
      {
        kind: "tool",
        category: "web",
        summary: "Opened `https://example.com/`",
        status: "done",
      },
    ],
    [
      "a summary of its reasoning",
      { type: "reasoning", summary: ["**First** this", "Then that"] },
      {
        kind: "agent_message",
        text: "",
        reasoning: "**First** this\n\nThen that",
        status: "done",
      },
    ],
    [
      "a subagent",
      {
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        status: "completed",
        prompt: "Look around",
        model: "mini",
        agentsStates: { t2: { status: "completed", message: "All fine" } },
      },
      {
        kind: "subagent",
        action: "invoke",
        title: "Subagent Invoked",
        status: "done",
        agents: [
          {
            id: "t2",
            role: "Subagent",
            typeName: "subagent",
            model: "mini",
            status: "done",
            details: [
              { label: "Instructions", text: "Look around" },
              { label: "Answer", text: "All fine", isResult: true },
            ],
          },
        ],
      },
    ],
    [
      "a subagent that has begun, by its name",
      {
        type: "subAgentActivity",
        kind: "started",
        agentPath: "/root/review",
        model: null,
      },
      {
        kind: "subagent",
        action: "invoke",
        title: "Subagent Invoked",
        status: "done",
        agents: [
          {
            id: "/root/review",
            role: "review",
            typeName: "subagent",
            status: "running",
            details: [],
          },
        ],
      },
    ],
  ])("shows %s", (_, item, shown) => {
    expect(activityOf(item)).toEqual([shown]);
  });

  it.each([
    { type: "reasoning", summary: [] },
    { type: "somethingNew", status: "completed" },
  ])("shows nothing for $type without content", (item) => {
    expect(activityOf(item)).toEqual([]);
  });
});
