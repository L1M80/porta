import { describe, expect, it } from "vitest";
import type {
  ApprovalRequest,
  SubagentItem,
  TranscriptItem,
} from "../../../contract/index.js";
import { placeholderStep } from "../../../step-recovery.js";
import { buildInteraction } from "../approvals.js";
import { stepsToItems } from "../items.js";

const HIDDEN = { kind: "hidden" };

function itemFor(step: unknown): TranscriptItem {
  return stepsToItems([step])[0];
}

function requestFor(step: unknown): ApprovalRequest {
  const item = itemFor(step);
  if (item.kind !== "approval")
    throw new Error(`Expected an approval, got ${item.kind}`);
  return item.request;
}

function waiting(step: Record<string, unknown>) {
  return {
    status: "CORTEX_STEP_STATUS_WAITING",
    metadata: {
      sourceTrajectoryStepInfo: { trajectoryId: "traj-1", stepIndex: 12 },
    },
    ...step,
  };
}

/** The buttons of a request, each with what it means. */
function choices({ options }: ApprovalRequest): string[] {
  return options.map(({ intent, label }) => `${intent}: ${label}`);
}

describe("stepsToItems", () => {
  it("returns one item per step, in order", () => {
    const items = stepsToItems([
      {
        type: "CORTEX_STEP_TYPE_USER_INPUT",
        userInput: { items: [{ text: "Go" }] },
      },
      {
        type: "CORTEX_STEP_TYPE_UNKNOWN_FUTURE",
        status: "CORTEX_STEP_STATUS_DONE",
      },
      { type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE" },
      {
        type: "CORTEX_STEP_TYPE_RUN_COMMAND",
        runCommand: { commandLine: "ls" },
      },
      {
        type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
        plannerResponse: { modifiedResponse: "Done." },
      },
    ]);

    expect(items.map(({ kind }) => kind)).toEqual([
      "user_message",
      "hidden",
      "hidden",
      "command",
      "agent_message",
    ]);
    expect(items[1]).toEqual(HIDDEN);
  });

  it("returns nothing for no steps", () => {
    expect(stepsToItems([])).toEqual([]);
  });

  it.each([
    ["no step at all", null],
    [
      "a field of another type",
      { type: "CORTEX_STEP_TYPE_USER_INPUT", userInput: { items: 5 } },
    ],
    [
      "calls that are not a list",
      {
        type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
        plannerResponse: { toolCalls: {} },
      },
    ],
  ])("hides only the step that has %s", (_name, step) => {
    const text = {
      type: "CORTEX_STEP_TYPE_USER_INPUT",
      userInput: { items: [{ text: "Go" }] },
    };

    expect(stepsToItems([text, step, text]).map(({ kind }) => kind)).toEqual([
      "user_message",
      "hidden",
      "user_message",
    ]);
  });

  it.each([
    ["QUEUED", "queued"],
    ["PENDING", "pending"],
    ["GENERATING", "generating"],
    ["RUNNING", "running"],
    ["WAITING", "waiting"],
    ["DONE", "done"],
    ["ERROR", "failed"],
    ["CANCELED", "canceled"],
    ["INTERRUPTED", "interrupted"],
    ["INVALID", "invalid"],
    ["SOMETHING_NEW", undefined],
  ])("maps the status %s to %s", (native, status) => {
    const item = itemFor({
      type: "CORTEX_STEP_TYPE_RUN_COMMAND",
      status: `CORTEX_STEP_STATUS_${native}`,
      runCommand: { commandLine: "ls" },
    });

    expect(item.status).toBe(status);
  });

  it("keeps the time of a step", () => {
    const createdAt = "2026-06-01T10:00:00.123Z";

    expect(
      itemFor({
        type: "CORTEX_STEP_TYPE_USER_INPUT",
        metadata: { createdAt },
        userInput: { items: [{ text: "Go" }] },
      }),
    ).toMatchObject({ createdAt });
  });
});

describe("user messages", () => {
  const userInput = (value: unknown, more = {}) => ({
    type: "CORTEX_STEP_TYPE_USER_INPUT",
    userInput: value,
    ...more,
  });

  it("trims texts and joins them with a blank line", () => {
    const step = userInput({
      items: [{ text: "  first " }, { text: " \n" }, {}, { text: "second" }],
    });

    expect(itemFor(step)).toEqual({
      kind: "user_message",
      text: "first\n\nsecond",
    });
  });

  it("keeps the ID that the sending client chose", () => {
    const step = userInput(
      { items: [{ text: "Go" }] },
      { clientMessageId: "opt-123" },
    );

    expect(itemFor(step)).toMatchObject({ clientMessageId: "opt-123" });
  });

  it.each([
    ["only whitespace", { items: [{ text: "  " }, { text: "\n" }] }],
    ["no content", undefined],
  ])("hides a message with %s", (_name, value) => {
    expect(itemFor(userInput(value))).toEqual(HIDDEN);
  });

  it("shows images with and without text", () => {
    const media = [{ mimeType: "image/jpeg", inlineData: "abc123" }];
    const attachments = [{ mimeType: "image/jpeg", data: "abc123" }];

    expect(
      itemFor(userInput({ items: [{ text: "Look" }], media })),
    ).toMatchObject({
      text: "Look",
      attachments,
    });
    expect(itemFor(userInput({ items: [], media }))).toMatchObject({
      text: "",
      attachments,
    });
    // An empty list is left out of the JSON.
    expect(itemFor(userInput({ media }))).toMatchObject({
      text: "",
      attachments,
    });
  });

  it("reads images in the older shape, and takes PNG as the default type", () => {
    const step = userInput({
      items: [{ text: "Look" }],
      media: [
        { payload: { case: "inlineData", value: "abc123" } },
        {
          mimeType: "image/png",
          payload: { case: "uri", value: "file:///a.png" },
        },
      ],
    });

    expect(itemFor(step)).toMatchObject({
      attachments: [{ mimeType: "image/png", data: "abc123" }],
    });
  });

  it("does not take a step that cannot be read for a message", () => {
    expect(itemFor(placeholderStep("too large"))).toMatchObject({
      kind: "tool",
      category: "other",
      summary: "too large",
    });
  });
});

describe("agent messages", () => {
  const response = (plannerResponse: unknown) => ({
    type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
    plannerResponse,
  });

  it("shows the answer with its reasoning, which is also the plan", () => {
    const step = response({
      modifiedResponse: "I will make the change.",
      thinking: "Look first, then patch.",
      thinkingDuration: "3.4s",
    });

    expect(itemFor(step)).toEqual({
      kind: "agent_message",
      text: "I will make the change.",
      reasoning: "Look first, then patch.",
      reasoningDuration: "3.4s",
      plan: "Look first, then patch.",
    });
  });

  it("uses the items as answer and plan while there is no response text", () => {
    const step = response({
      modifiedResponse: " ",
      items: [
        { text: "Inspect the UI" },
        { text: " " },
        { text: "Add a panel" },
      ],
    });
    const text = "Inspect the UI\n\nAdd a panel";

    expect(itemFor(step)).toEqual({ kind: "agent_message", text, plan: text });
  });

  it("has no plan when there is only an answer", () => {
    const step = response({
      modifiedResponse: "Done.",
      items: [{ text: "Older text" }],
    });

    expect(itemFor(step)).toEqual({ kind: "agent_message", text: "Done." });
  });

  it("shows reasoning before there is an answer", () => {
    expect(
      itemFor(response({ modifiedResponse: "", thinking: "Let me see" })),
    ).toEqual({
      kind: "agent_message",
      text: "",
      reasoning: "Let me see",
      plan: "Let me see",
    });
  });

  it.each([
    [
      "blank texts",
      { modifiedResponse: "  ", thinking: " ", items: [{ text: " " }] },
    ],
    ["no content", undefined],
  ])("hides a response with %s", (_name, value) => {
    expect(itemFor(response(value))).toEqual(HIDDEN);
  });
});

describe("commands", () => {
  const command = (runCommand: unknown, more = {}) => ({
    type: "CORTEX_STEP_TYPE_RUN_COMMAND",
    runCommand,
    ...more,
  });

  it("shows what ran and what came out", () => {
    const step = command(
      {
        commandLine: "npm test",
        proposedCommandLine: "npm install",
        cwd: "/work/porta",
        commandId: "cmd-1",
        exitCode: 0,
        combinedOutput: { full: "all output" },
        output: "short output",
      },
      { status: "CORTEX_STEP_STATUS_DONE" },
    );

    expect(itemFor(step)).toEqual({
      kind: "command",
      status: "done",
      command: "npm test",
      cwd: "/work/porta",
      commandId: "cmd-1",
      exitCode: 0,
      output: "all output",
    });
  });

  it("reads the older command and output fields", () => {
    expect(itemFor(command({ command: "npm", output: "text" }))).toMatchObject({
      command: "npm",
      output: "text",
    });
  });

  it("shows the proposed command while it waits, and asks for approval", () => {
    const step = command(
      {
        commandLine: "npm test",
        proposedCommandLine: "npm install",
        cwd: "/work/porta",
      },
      waiting({}),
    );
    const item = itemFor(step);

    expect(item).toMatchObject({
      kind: "command",
      status: "waiting",
      command: "npm install",
      approval: {
        kind: "command",
        title: "Run this command?",
        subject: "npm install",
        cwd: "/work/porta",
      },
    });
    expect(item.kind === "command" && choices(item.approval!)).toEqual([
      "deny: Reject",
      "allow: Approve",
    ]);
  });

  it("keeps its card when the native step also asks for a permission", () => {
    const step = command(
      { proposedCommandLine: "npm test" },
      waiting({
        requestedInteraction: {
          permission: { resource: { action: "command", target: "npm test" } },
        },
      }),
    );

    expect(itemFor(step)).toMatchObject({
      kind: "command",
      approval: { kind: "command" },
    });
  });

  it("shows the proposed command when it never ran", () => {
    const step = command(
      { proposedCommandLine: "rm -r dist" },
      { status: "CORTEX_STEP_STATUS_CANCELED" },
    );
    const item = itemFor(step);

    expect(item).toMatchObject({ command: "rm -r dist", status: "canceled" });
    expect(item).toHaveProperty("approval", undefined);
  });

  it.each([
    ["no command line", {}],
    ["no content", undefined],
  ])("hides a command with %s", (_name, runCommand) => {
    expect(itemFor(command(runCommand, waiting({})))).toEqual(HIDDEN);
  });

  it("passes on output that arrives later", () => {
    const step = {
      type: "CORTEX_STEP_TYPE_COMMAND_STATUS",
      commandStatus: {
        commandId: "cmd-1",
        status: "CORTEX_STEP_STATUS_DONE",
        combined: "a.txt\nb.txt",
      },
    };

    expect(itemFor(step)).toEqual({
      kind: "command_output",
      commandId: "cmd-1",
      output: "a.txt\nb.txt",
    });
  });

  it.each([
    [
      "is not final",
      { status: "CORTEX_STEP_STATUS_RUNNING", combined: "partial" },
    ],
    ["is empty", { status: "CORTEX_STEP_STATUS_DONE", combined: "" }],
  ])("hides later output that %s", (_name, commandStatus) => {
    expect(
      itemFor({
        type: "CORTEX_STEP_TYPE_COMMAND_STATUS",
        commandStatus: { commandId: "cmd-1", ...commandStatus },
      }),
    ).toEqual(HIDDEN);
  });
});

describe("file changes", () => {
  it("shows the file and its diff", () => {
    const step = {
      type: "CORTEX_STEP_TYPE_CODE_ACTION",
      codeAction: {
        description: "Rename the helper",
        actionResult: {
          edit: {
            absoluteUri: "file:///work/porta/src/a.ts",
            diff: {
              unifiedDiff: {
                lines: [
                  { type: "UNIFIED_DIFF_LINE_TYPE_HUNK_HEADER", text: "-1 +1" },
                  { type: "UNIFIED_DIFF_LINE_TYPE_UNCHANGED", text: "same" },
                  { type: "UNIFIED_DIFF_LINE_TYPE_DELETE", text: "old" },
                  { type: "UNIFIED_DIFF_LINE_TYPE_INSERT", text: "new" },
                  { type: "UNIFIED_DIFF_LINE_TYPE_INSERT" },
                ],
              },
            },
          },
        },
      },
    };

    expect(itemFor(step)).toEqual({
      kind: "file_change",
      description: "Rename the helper",
      path: "file:///work/porta/src/a.ts",
      diff: [
        { type: "hunk", text: "-1 +1" },
        { type: "context", text: "same" },
        { type: "remove", text: "old" },
        { type: "add", text: "new" },
        { type: "add", text: "" },
      ],
    });
  });

  it.each([
    ["edit_file", "edit"],
    ["write_to_file", "create"],
    ["replace_file_content", "edit"],
    ["multi_replace_file_content", "edit"],
    ["another_tool", undefined],
  ])("takes the operation from the tool %s", (name, operation) => {
    const item = itemFor({
      type: "CORTEX_STEP_TYPE_CODE_ACTION",
      metadata: { toolCall: { name } },
      codeAction: {},
    });

    expect(item).toMatchObject({
      kind: "file_change",
      description: "Code change",
    });
    expect(item).toHaveProperty("operation", operation);
  });

  // Shapes captured from Antigravity 2.43.
  it.each([
    ["is new", {}, { createFile: true }, "create"],
    [
      "is new, although it could be overwritten",
      { overwrite: true },
      { createFile: true },
      "create",
    ],
    ["was overwritten", { overwrite: true }, {}, "edit"],
  ])("says whether a file %s", (_name, more, edit, operation) => {
    const absoluteUri = "file:///work/a.ts";
    const step = {
      type: "CORTEX_STEP_TYPE_CODE_ACTION",
      metadata: { toolCall: { name: "write_file" } },
      codeAction: {
        actionSpec: { createFile: { path: { absoluteUri }, ...more } },
        actionResult: { edit: { absoluteUri, ...edit } },
      },
    };

    expect(itemFor(step)).toMatchObject({ operation, path: absoluteUri });
  });

  it.each([
    ["edit_file", { command: { file: { absoluteUri: "file:///a.ts" } } }],
    ["write_file", { createFile: { path: { absoluteUri: "file:///a.ts" } } }],
  ])("names the file when %s failed", (name, actionSpec) => {
    const step = {
      type: "CORTEX_STEP_TYPE_CODE_ACTION",
      status: "CORTEX_STEP_STATUS_ERROR",
      metadata: { toolCall: { name } },
      codeAction: { actionSpec },
    };

    expect(itemFor(step)).toMatchObject({
      kind: "file_change",
      status: "failed",
      path: "file:///a.ts",
    });
  });

  it("hides a change without content", () => {
    expect(itemFor({ type: "CORTEX_STEP_TYPE_CODE_ACTION" })).toEqual(HIDDEN);
  });
});

describe("tool lines", () => {
  const src = "file:///work/porta/src";
  const viewed = (viewFile: object) => ({
    viewFile: { absolutePathUri: `${src}/main.ts`, ...viewFile },
  });
  const item = { absoluteUri: `${src}/a.ts` };

  it.each([
    [
      "GREP_SEARCH",
      {
        grepSearch: {
          query: "TODO",
          results: [{}, {}, {}],
          searchPathUri: src,
        },
      },
      "search",
      "Searched `TODO` in **src** — 3 results",
    ],
    [
      "GREP_SEARCH",
      { grepSearch: { query: "a`b", results: [{}] } },
      "search",
      "Searched `` a`b `` — 1 result",
    ],
    [
      "FIND",
      { find: { pattern: "*.ts", results: [{}, {}] } },
      "search",
      "Find `*.ts` — 2 results",
    ],
    ["FIND", { find: {} }, "search", "Find `*` — 0 results"],
    ["VIEW_FILE", viewed({}), "read", "Viewed **main\\.ts**"],
    // It counts from 0, and leaves that out.
    [
      "VIEW_FILE",
      viewed({ endLine: 79, numLines: 80 }),
      "read",
      "Viewed **main\\.ts**",
    ],
    [
      "VIEW_FILE",
      viewed({ endLine: 49, numLines: 80 }),
      "read",
      "Viewed **main\\.ts** #L1-50",
    ],
    [
      "VIEW_FILE",
      viewed({ startLine: 9, endLine: 49, numLines: 80 }),
      "read",
      "Viewed **main\\.ts** #L10-50",
    ],
    [
      "VIEW_FILE",
      viewed({ startLine: 9 }),
      "read",
      "Viewed **main\\.ts** #L10-",
    ],
    [
      "VIEW_FILE_OUTLINE",
      { viewFileOutline: { absolutePathUri: `${src}/My%20App.tsx` } },
      "outline",
      "Outlined **My App\\.tsx**",
    ],
    [
      "VIEW_CODE_ITEM",
      { viewCodeItem: { ...item, nodePaths: ["Foo.bar", "Baz"] } },
      "inspect",
      "Analyzed **a\\.ts** → Foo\\.bar, Baz",
    ],
    [
      "VIEW_CODE_ITEM",
      { viewCodeItem: item },
      "inspect",
      "Analyzed **a\\.ts**",
    ],
    [
      "LIST_DIRECTORY",
      { listDirectory: { directoryPathUri: src, results: [{}, {}] } },
      "list",
      "Listed **src\\/** — 2 items",
    ],
    [
      "LIST_DIRECTORY",
      { listDirectory: { directoryPathUri: src } },
      "list",
      "Listed **src\\/** — 0 items",
    ],
    [
      "SEND_COMMAND_INPUT",
      { sendCommandInput: { terminate: true } },
      "other",
      "⏹ Sending termination to command",
    ],
  ])("describes %s with %j", (type, content, category, summary) => {
    const step = {
      type: `CORTEX_STEP_TYPE_${type}`,
      status: "CORTEX_STEP_STATUS_DONE",
      ...content,
    };

    expect(itemFor(step)).toEqual({
      kind: "tool",
      category,
      summary,
      status: "done",
    });
  });

  it.each([
    ["GREP_SEARCH", { grepSearch: { query: "a" } }, "Searched `a`"],
    ["FIND", { find: { pattern: "a" } }, "Find `a`"],
    [
      "LIST_DIRECTORY",
      { listDirectory: { directoryPathUri: src } },
      "Listed **src\\/**",
    ],
  ])("does not count while %s is running", (type, content, summary) => {
    const status = "CORTEX_STEP_STATUS_RUNNING";

    expect(
      itemFor({ type: `CORTEX_STEP_TYPE_${type}`, status, ...content }),
    ).toMatchObject({ status: "running", summary });
  });

  it.each([
    "GREP_SEARCH",
    "FIND",
    "SEARCH_WEB",
    "VIEW_FILE",
    "VIEW_FILE_OUTLINE",
    "VIEW_CODE_ITEM",
    "LIST_DIRECTORY",
    "SEND_COMMAND_INPUT",
  ])("hides %s without content", (type) => {
    expect(itemFor({ type: `CORTEX_STEP_TYPE_${type}` })).toEqual(HIDDEN);
  });
});

describe("tools that only a thread shows", () => {
  // Shapes captured from Antigravity 2.43.
  const generic = (name: string, stepRenderInfo: object, more = {}) => ({
    type: "CORTEX_STEP_TYPE_GENERIC",
    status: "CORTEX_STEP_STATUS_DONE",
    metadata: { toolCall: { name } },
    generic: { args: {}, result: { stepRenderInfo } },
    ...more,
  });
  const killed = {
    titlePrefix: "Killed task",
    titleParts: [{ text: "npm run *" }],
  };
  const inChatAndThread = (step: unknown) =>
    [{}, { asWork: true }].map((view) => stepsToItems([step], view)[0]);

  it.each([
    ["with Antigravity's own title", killed, "Killed task `npm run *`"],
    ["with a title that is complete", { titlePrefix: "Rested" }, "Rested"],
    ["by its name", {}, "Used `manage_task`"],
  ])("are shown %s", (_name, info, summary) => {
    const line = { kind: "tool", category: "other", summary, status: "done" };

    expect(inChatAndThread(generic("manage_task", info))).toEqual([
      HIDDEN,
      line,
    ]);
  });

  it.each([
    [
      "SEARCH_WEB",
      { searchWeb: { query: "node ws" } },
      { category: "web", summary: "Searched the web for `node ws`" },
    ],
    [
      "SEND_COMMAND_INPUT",
      { sendCommandInput: {} },
      { category: "other", summary: "Sent input to a running command" },
    ],
  ])("are described when they are %s", (type, content, line) => {
    const step = { type: `CORTEX_STEP_TYPE_${type}`, ...content };

    expect(inChatAndThread(step)).toEqual([HIDDEN, { kind: "tool", ...line }]);
  });

  it("are shown while they run when they come from another server", () => {
    const step = {
      type: "CORTEX_STEP_TYPE_MCP_TOOL",
      status: "CORTEX_STEP_STATUS_RUNNING",
      metadata: { toolCall: { name: "create_issue" } },
    };

    expect(inChatAndThread(step)).toMatchObject([
      HIDDEN,
      { status: "running", summary: "Used `create_issue`" },
    ]);
  });

  it("are left out when Antigravity does not show them either", () => {
    const note = generic("update_steps", { hidden: true });
    const running = generic(
      "update_steps",
      {},
      {
        status: "CORTEX_STEP_STATUS_RUNNING",
      },
    );

    expect(inChatAndThread(note)).toEqual([HIDDEN, HIDDEN]);
    // Only its end tells that it is one.
    expect(inChatAndThread(running)).toEqual([HIDDEN, HIDDEN]);
  });

  it("are left out when a command has printed nothing new", () => {
    const step = {
      type: "CORTEX_STEP_TYPE_COMMAND_STATUS",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { toolCall: { name: "command_status" } },
      commandStatus: { commandId: "c1" },
    };

    expect(inChatAndThread(step)).toEqual([HIDDEN, HIDDEN]);
  });

  it("leave a question to the thread, which keeps it with its answer", () => {
    const step = {
      type: "CORTEX_STEP_TYPE_ASK_QUESTION",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { toolCall: { name: "ask_question" } },
      askQuestion: { questions: [{ question: "Which store?" }] },
    };
    const [inChat, inThread] = inChatAndThread(step);

    expect(inChat).toMatchObject({ kind: "approval" });
    expect(inThread).toEqual(HIDDEN);
  });
});

describe("file access requests", () => {
  const path = "file:///work/porta/src/a.ts";
  const filePermissionRequest = { absolutePathUri: path };

  it.each([
    ["VIEW_FILE", { filePermissionRequest }, "read"],
    ["VIEW_FILE", { viewFile: { filePermissionRequest } }, "read"],
    ["LIST_DIRECTORY", { listDirectory: { filePermissionRequest } }, "read"],
    ["GREP_SEARCH", { grepSearch: { filePermissionRequest } }, "read"],
    [
      "VIEW_FILE_OUTLINE",
      { viewFileOutline: { filePermissionRequest } },
      "read",
    ],
    ["VIEW_CODE_ITEM", { viewCodeItem: { filePermissionRequest } }, "read"],
    ["CODE_ACTION", { codeAction: { filePermissionRequest } }, "write"],
  ])("replaces the card of %s", (type, content, access) => {
    const request = requestFor(
      waiting({ type: `CORTEX_STEP_TYPE_${type}`, ...content }),
    );

    expect(request).toMatchObject({
      kind: "file_access",
      title: `Allow ${access} access to this path:`,
      subject: path,
    });
    expect(choices(request)).toEqual([
      "deny: Deny",
      "allow: Allow Once",
      "allow: Allow This Conversation",
    ]);
  });

  it.each([
    ["write_file", "Allow write access to this path:"],
    ["read_file", "Allow read access to this path:"],
    ["delete_file", "File access requested:"],
  ])("names the access that %s needs", (action, title) => {
    const step = waiting({
      filePermissionRequest: { absolutePathUri: path, action },
    });

    expect(requestFor(step).title).toBe(title);
  });

  it("says when the path is a directory, and why it was blocked", () => {
    const request = requestFor(
      waiting({
        filePermissionRequest: {
          absolutePathUri: "file:///work",
          isDirectory: true,
          blockReason: "BLOCK_REASON_OUTSIDE_WORKSPACE",
        },
      }),
    );

    expect(request).toMatchObject({
      subject: "file:///work",
      isDirectory: true,
      detail: "outside workspace",
    });
  });

  it.each([
    ["read_file", "Allow read access to this path:"],
    ["write_file", "Allow write access to this path:"],
  ])(
    "takes %s from a requested interaction, which has no scope",
    (action, title) => {
      const request = requestFor(
        waiting({
          type: "CORTEX_STEP_TYPE_REQUESTED_INTERACTION",
          requestedInteraction: {
            permission: { resource: { action, target: path } },
          },
        }),
      );

      expect(request).toMatchObject({
        kind: "file_access",
        title,
        subject: path,
      });
      expect(choices(request)).toEqual(["deny: Deny", "allow: Allow"]);
    },
  );
});

describe("a step that has the permission it asked for", () => {
  const filePermissionRequest = {
    absolutePathUri: "file:///work/a.ts",
    action: "write_file",
  };

  it("shows what it did", () => {
    const step = {
      type: "CORTEX_STEP_TYPE_VIEW_FILE",
      status: "CORTEX_STEP_STATUS_DONE",
      viewFile: { absolutePathUri: "file:///work/a.ts", filePermissionRequest },
    };

    expect(itemFor(step)).toMatchObject({
      kind: "tool",
      summary: "Viewed **a\\.ts**",
    });
  });

  it.each([
    ["on the change", { codeAction: { filePermissionRequest } }],
    ["on the step", { codeAction: {}, filePermissionRequest }],
  ])("names the file of a change that was refused: %s", (_name, content) => {
    const step = {
      type: "CORTEX_STEP_TYPE_CODE_ACTION",
      status: "CORTEX_STEP_STATUS_CANCELED",
      ...content,
    };

    expect(itemFor(step)).toMatchObject({
      kind: "file_change",
      status: "canceled",
      path: "file:///work/a.ts",
    });
  });

  it("keeps the request in a chat when there is nothing else to show", () => {
    const step = {
      type: "CORTEX_STEP_TYPE_GENERIC",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { toolCall: { name: "read_url_content" } },
      generic: { args: { Url: "https://a.example/b" } },
      requestedInteraction: {
        permission: { resource: { action: "read_url", target: "a.example" } },
      },
    };

    expect(requestFor(step)).toMatchObject({
      subject: "a.example",
      options: [],
    });
    expect(stepsToItems([step], { asWork: true })[0]).toMatchObject({
      kind: "tool",
      summary: "Opened `https://a.example/b`",
    });
  });
});

describe("tool requests", () => {
  // Shape captured from a live Antigravity 2.11 Language Server.
  const readUrl = {
    type: "CORTEX_STEP_TYPE_GENERIC",
    status: "CORTEX_STEP_STATUS_WAITING",
    metadata: {
      sourceTrajectoryStepInfo: { trajectoryId: "traj-1", stepIndex: 12 },
      toolCall: { name: "read_url_content" },
    },
    requestedInteraction: {
      permission: {
        resource: { action: "read_url", target: "example.com" },
        triggerSource: { type: "TYPE_DEFAULT_GRANT", detail: "read_url(*)" },
      },
    },
    generic: {
      args: { Url: "https://example.com", toolSummary: "Read URL content" },
    },
  };

  it.each([
    "CORTEX_STEP_TYPE_GENERIC",
    "CORTEX_STEP_TYPE_READ_URL_CONTENT",
    "CORTEX_STEP_TYPE_MCP_TOOL",
    "UNKNOWN_TOOL",
  ])("shows a request attached to %s", (type) => {
    const request = requestFor({ ...readUrl, type });

    expect(request).toMatchObject({
      kind: "tool",
      title: "Allow web access to:",
      subject: "example.com",
      detail: "Read URL content (read_url(*))",
    });
    expect(choices(request)).toEqual(["deny: Deny", "allow: Allow"]);
  });

  it("also shows a request of a command that is not known yet", () => {
    const request = requestFor({
      ...readUrl,
      type: "CORTEX_STEP_TYPE_RUN_COMMAND",
    });

    expect(request.kind).toBe("tool");
  });

  it.each([
    [
      "the tool when the resource is unknown",
      {
        metadata: { toolCall: { name: "custom_tool" } },
        requestedInteraction: { permission: {} },
      },
      { subject: "custom_tool", detail: "Permission requested (custom_tool)" },
    ],
    [
      "the action when nothing else is known",
      {
        requestedInteraction: {
          permission: { resource: { action: "browse" } },
        },
      },
      { subject: "browse", detail: "Permission requested (browse)" },
    ],
    [
      "a fallback when nothing is known",
      { requestedInteraction: { permission: {} } },
      { subject: "Permission requested", detail: undefined },
    ],
    [
      "the summary of the step before the one in the arguments",
      {
        metadata: { toolSummary: "Open the page" },
        generic: { args: { toolSummary: "Read URL content" } },
        requestedInteraction: { permission: { resource: { target: "a" } } },
      },
      { subject: "a", detail: "Open the page" },
    ],
    [
      "the target alone when the summary is no text",
      {
        generic: { args: { toolSummary: 5 } },
        requestedInteraction: { permission: { resource: { target: "a" } } },
      },
      { subject: "a", detail: undefined },
    ],
  ])("names %s", (_name, step, expected) => {
    const request = requestFor(step);

    expect(request.title).toBe("Allow tool access:");
    expect(request).toEqual(expect.objectContaining(expected));
  });
});

describe("questions", () => {
  const ask = (questions: unknown[], more = {}) =>
    waiting({
      type: "CORTEX_STEP_TYPE_ASK_QUESTION",
      askQuestion: { questions },
      ...more,
    });

  it("shows the questions with their options", () => {
    const request = requestFor(
      ask([
        {
          question: "Which store?",
          options: [
            { id: "a", text: "SQLite" },
            { text: "Other" },
            { id: "c", text: "Write my own" },
            {},
          ],
        },
        {
          question: "Which languages?",
          options: [{ id: "de", text: "German" }],
          isMultiSelect: true,
        },
        { question: "What else?" },
        {},
      ]),
    );

    expect(request).toMatchObject({
      kind: "question",
      title: "Input requested",
    });
    expect(request.questions).toEqual([
      {
        id: "0",
        text: "Which store?",
        options: [
          { id: "a", label: "SQLite", allowsText: false },
          { id: "Other", label: "Other", allowsText: true },
          { id: "c", label: "Write my own", allowsText: true },
          { id: "0-3", label: "0-3", allowsText: false },
        ],
        multiSelect: false,
        allowsText: false,
      },
      {
        id: "1",
        text: "Which languages?",
        options: [{ id: "de", label: "German", allowsText: false }],
        multiSelect: true,
        allowsText: false,
      },
      {
        id: "2",
        text: "What else?",
        options: [],
        multiSelect: false,
        allowsText: true,
      },
      { id: "3", text: "", options: [], multiSelect: false, allowsText: true },
    ]);
    expect(choices(request)).toEqual(["deny: Skip"]);
  });

  it("takes a question that any step asks through a requested interaction", () => {
    const request = requestFor(
      waiting({
        type: "CORTEX_STEP_TYPE_GENERIC",
        requestedInteraction: {
          askQuestion: { questions: [{ question: "Go on?" }] },
        },
      }),
    );

    expect(request.questions).toMatchObject([{ text: "Go on?" }]);
  });

  it.each([
    [{ selectedOptionIds: ["a"] }, { optionIds: ["a"] }],
    [
      { selectedOptionIds: ["b"], writeInResponse: "DuckDB" },
      { optionIds: ["b"], text: "DuckDB" },
    ],
    [{ writeInResponse: "DuckDB" }, { optionIds: [], text: "DuckDB" }],
    [{}, undefined],
  ])("shows a settled question with the answer %j", (given, answer) => {
    const step = ask(
      [
        {
          question: "Which store?",
          options: [
            { id: "a", text: "SQLite" },
            { id: "b", text: "Other" },
          ],
          ...given,
        },
      ],
      { status: "CORTEX_STEP_STATUS_DONE" },
    );

    const { options, questions } = requestFor(step);
    expect(options).toEqual([]);
    expect(questions?.[0].answer).toEqual(answer);
  });

  it.each([
    [
      "without questions",
      { type: "CORTEX_STEP_TYPE_ASK_QUESTION", askQuestion: {} },
    ],
    [
      "that another kind of step only mentions",
      {
        type: "CORTEX_STEP_TYPE_GENERIC",
        askQuestion: { questions: [{ question: "Go on?" }] },
      },
    ],
  ])("hides a question %s", (_name, step) => {
    expect(itemFor(waiting(step))).toEqual(HIDDEN);
  });
});

describe("the order of requests on one step", () => {
  const filePermissionRequest = { absolutePathUri: "file:///work/a.ts" };
  const permission = {
    resource: { action: "read_url", target: "example.com" },
  };
  const askQuestion = { questions: [{ question: "Go on?" }] };

  it.each([
    [
      "file_access",
      {
        filePermissionRequest,
        requestedInteraction: { permission, askQuestion },
      },
    ],
    ["tool", { requestedInteraction: { permission, askQuestion } }],
    ["question", { requestedInteraction: { askQuestion } }],
  ])("asks for %s first", (kind, step) => {
    expect(
      requestFor(
        waiting({ type: "CORTEX_STEP_TYPE_VIEW_FILE", viewFile: {}, ...step }),
      ).kind,
    ).toBe(kind);
  });
});

describe("requests that cannot be answered", () => {
  const requests: [string, Record<string, unknown>][] = [
    [
      "file access",
      { filePermissionRequest: { absolutePathUri: "file:///work/a.ts" } },
    ],
    [
      "a tool",
      {
        requestedInteraction: {
          permission: { resource: { action: "read_url" } },
        },
      },
    ],
    [
      "a question",
      {
        type: "CORTEX_STEP_TYPE_ASK_QUESTION",
        askQuestion: { questions: [{ question: "Go on?" }] },
      },
    ],
    [
      "a command",
      {
        type: "CORTEX_STEP_TYPE_RUN_COMMAND",
        runCommand: { commandLine: "ls" },
      },
    ],
  ];

  function optionsOf(step: unknown) {
    const item = itemFor(step);
    if (item.kind === "approval") return item.request.options;
    return item.kind === "command" ? item.approval?.options : undefined;
  }

  it.each(requests)(
    "offers nothing for %s without a trajectory",
    (_name, step) => {
      expect(optionsOf(waiting({ ...step, metadata: {} }))).toEqual([]);
    },
  );

  it.each(requests.slice(0, 3))(
    "offers nothing for %s that is settled",
    (_name, step) => {
      expect(
        optionsOf(waiting({ ...step, status: "CORTEX_STEP_STATUS_DONE" })),
      ).toEqual([]);
    },
  );

  it("offers nothing for file access without a path", () => {
    const request = requestFor(
      waiting({ filePermissionRequest: { isDirectory: true } }),
    );

    expect(request.options).toEqual([]);
    expect(request.subject).toBeUndefined();
  });
});

describe("errors of the agent", () => {
  const FAILED = "CORTEX_STEP_STATUS_ERROR";
  const RESPONSE = "CORTEX_STEP_TYPE_PLANNER_RESPONSE";

  it.each([
    [
      { errorMessage: { error: { userErrorMessage: "Quota exceeded" } } },
      "Quota exceeded",
    ],
    [{ error: { shortError: "Overloaded" } }, "Overloaded"],
    [
      {},
      "Antigravity reported an error. Open the conversation there to see it.",
    ],
  ])("says what went wrong: %j", (content, message) => {
    const type = "CORTEX_STEP_TYPE_ERROR_MESSAGE";

    expect(itemFor({ type, ...content })).toEqual({ kind: "error", message });
    expect(itemFor({ type: RESPONSE, status: FAILED, ...content })).toEqual({
      kind: "error",
      status: "failed",
      message,
    });
  });

  it("keeps what an answer said before it failed", () => {
    const step = {
      type: RESPONSE,
      status: FAILED,
      plannerResponse: { modifiedResponse: "The cache is" },
      error: { shortError: "Overloaded" },
    };

    expect(itemFor(step)).toMatchObject({
      kind: "agent_message",
      text: "The cache is",
      error: "Overloaded",
    });
  });

  it("does not take a tool that failed for one", () => {
    const step = {
      type: "CORTEX_STEP_TYPE_VIEW_FILE",
      status: FAILED,
      viewFile: { absolutePathUri: "file:///work/none.ts" },
      error: { shortError: "no such file" },
    };

    expect(itemFor(step)).toMatchObject({ kind: "tool", status: "failed" });
  });
});

describe("subagents", () => {
  const call = (name: string, args: unknown) => ({
    name,
    argumentsJson: JSON.stringify(args),
  });
  const toolCall = (name: string, args: unknown) => ({
    type: "CORTEX_STEP_TYPE_TOOL_CALL",
    metadata: { toolCall: call(name, args) },
  });
  const planned = (...toolCalls: unknown[]) => ({
    type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
    plannerResponse: { toolCalls },
  });
  const invoke = (...roles: string[]) =>
    call("invoke_subagent", { Subagents: roles.map((Role) => ({ Role })) });
  const marker = {
    type: "CORTEX_STEP_TYPE_INVOKE_SUBAGENT",
    status: "CORTEX_STEP_STATUS_DONE",
  };

  function rolesOf(items: TranscriptItem[]) {
    return items.flatMap((item) =>
      item.kind === "subagent" ? [item.agents.map(({ role }) => role)] : [],
    );
  }

  it("shows a call with its details", () => {
    const step = toolCall("invoke_subagent", {
      Subagents: [
        {
          Role: "Config Auditor",
          TypeName: "research",
          ModelTier: "pro",
          Prompt: "Audit it",
        },
      ],
      toolAction: "Invoking research subagent",
    });

    expect(itemFor(step)).toEqual({
      kind: "subagent",
      action: "invoke",
      title: "Subagent Invoked",
      description: "Invoking research subagent",
      agents: [
        {
          role: "Config Auditor",
          typeName: "research",
          model: "pro",
          details: [{ label: "Instructions", text: "Audit it" }],
        },
      ],
    });
  });

  it("shows the native details of a marker", () => {
    const step = {
      type: "CORTEX_STEP_TYPE_INVOKE_SUBAGENT",
      status: "CORTEX_STEP_STATUS_RUNNING",
      metadata: {
        toolSummary: "Review team",
        toolAction: "Running two reviews",
      },
      invokeSubagent: {
        subagents: [
          {
            role: "Bug Hunter",
            typeName: "general-purpose",
            initialPrompt: "Find bugs",
            modelTier: "MODEL_TIER_PRO",
          },
          { role: " " },
        ],
      },
    };

    expect(itemFor(step)).toEqual({
      kind: "subagent",
      status: "running",
      action: "invoke",
      title: "Review team",
      description: "Running two reviews",
      agents: [
        {
          role: "Bug Hunter",
          typeName: "general-purpose",
          model: "MODEL_TIER_PRO",
          details: [{ label: "Instructions", text: "Find bugs" }],
        },
        { role: "Subagent", typeName: "subagent", details: [] },
      ],
    });
  });

  // The names of the fields differ between versions.
  const reviewer = {
    role: "Reviewer",
    typeName: "research",
    model: "pro",
    details: [{ label: "Instructions", text: "Review it" }],
  };

  it.each([
    {
      Role: "Reviewer",
      TypeName: "research",
      Model: "pro",
      Prompt: "Review it",
    },
    {
      role: "Reviewer",
      typeName: "research",
      model: "pro",
      prompt: "Review it",
    },
    {
      Role: " Reviewer ",
      Name: "research",
      ModelTier: "pro",
      InitialPrompt: "Review it\n",
    },
    {
      role: "Reviewer",
      name: "research",
      modelTier: "pro",
      initialPrompt: "Review it",
    },
  ])("reads the subagent %j", (agent) => {
    const step = {
      type: "CORTEX_STEP_TYPE_SUBAGENT",
      invokeSubagent: { subagents: [agent] },
    };

    expect(itemFor(step)).toMatchObject({
      title: "Subagent Invoked",
      agents: [reviewer],
    });
    for (const list of ["Subagents", "subagents"]) {
      expect(
        itemFor(toolCall("invoke_subagent", { [list]: [null, "x", agent] })),
      ).toMatchObject({
        title: "Subagent Invoked",
        agents: [reviewer],
      });
    }
  });

  it.each([
    { SubagentName: "Reviewer", Prompt: "Review it" },
    { subagentName: "Reviewer", prompt: "Review it" },
    { Role: "Reviewer", Prompt: "Review it" },
    { role: "Reviewer", prompt: "Review it" },
  ])("reads the older form for a single subagent from %j", (args) => {
    const { role, details } = reviewer;

    expect(itemFor(toolCall("invoke_subagent", args))).toMatchObject({
      title: "Subagent Invoked",
      agents: [{ role, typeName: "subagent", details }],
    });
  });

  it("prefers what the step says about a single subagent", () => {
    const step = {
      ...toolCall("invoke_subagent", {
        Role: "Other",
        Prompt: "Something else",
      }),
      invokeSubagent: { subagentName: "Reviewer", prompt: "Review it" },
    };
    const { role, details } = reviewer;

    expect(itemFor(step)).toMatchObject({ agents: [{ role, details }] });
  });

  it("explains a marker with the call that the response before it announced", () => {
    const items = stepsToItems([
      planned(invoke("Integration", "Security")),
      marker,
    ]);

    expect(items[0]).toEqual(HIDDEN);
    expect(items[1]).toMatchObject({
      status: "done",
      title: "2 Subagents Invoked",
    });
    expect(rolesOf(items)).toEqual([["Integration", "Security"]]);
  });

  it.each([
    ["marker", marker.type],
    ["step of another type", "CORTEX_STEP_TYPE_TOOL_CALL"],
  ])(
    "gives each marker its own call, next to a %s that has one",
    (_name, type) => {
      const withOwnCall = { type, metadata: { toolCall: invoke("Second") } };
      const items = stepsToItems([
        planned(
          invoke("First"),
          call("send_message", {}),
          invoke("Second"),
          invoke("Third"),
        ),
        marker,
        withOwnCall,
        marker,
        marker,
      ]);

      expect(rolesOf(items)).toEqual([
        ["First"],
        ["Second"],
        ["Third"],
        ["Subagent"],
      ]);
    },
  );

  it("never uses a call from before the last response", () => {
    const items = stepsToItems([planned(invoke("Stale")), planned(), marker]);

    expect(rolesOf(items)).toEqual([["Subagent"]]);
  });

  it.each([
    [
      "define_subagent",
      {
        name: "reviewer",
        description: "Reviews code",
        system_prompt: "Be strict",
      },
      {
        action: "define",
        title: "Define reviewer",
        agents: [
          {
            role: "reviewer",
            typeName: "definition",
            details: [
              { label: "Description", text: "Reviews code" },
              { label: "System prompt", text: "Be strict" },
            ],
          },
        ],
      },
    ],
    [
      "send_message",
      { Recipient: "agent-1", Message: "Check the parser" },
      {
        action: "message",
        title: "Message to agent-1",
        agents: [
          {
            role: "agent-1",
            typeName: "message",
            details: [{ label: "Message", text: "Check the parser" }],
          },
        ],
      },
    ],
    [
      "manage_subagents",
      { Action: "kill", ConversationIds: ["one", 2, " ", "two"] },
      {
        action: "manage",
        title: "Stop Subagents",
        agents: [
          {
            role: "kill",
            typeName: "manage",
            details: [{ label: "Conversation IDs", text: "one\ntwo" }],
          },
        ],
      },
    ],
    [
      "manage_subagents",
      { Action: "KILL_ALL" },
      {
        title: "Stop All Subagents",
        agents: [{ role: "KILL ALL", typeName: "manage", details: [] }],
      },
    ],
    ["manage_subagents", { Action: "list" }, { title: "List Subagents" }],
    [
      "manage_subagents",
      {},
      {
        title: "Manage Subagents",
        agents: [{ role: "Manage", typeName: "manage", details: [] }],
      },
    ],
    [
      "define_subagent",
      {},
      {
        title: "Define Subagent definition",
        agents: [{ typeName: "definition", details: [] }],
      },
    ],
    [
      "send_message",
      { toolSummary: "Ask for news", toolAction: "Asking" },
      {
        title: "Ask for news",
        description: "Asking",
        agents: [{ role: "Subagent", typeName: "message", details: [] }],
      },
    ],
  ])("describes %s with %j", (name, args, expected) => {
    expect(itemFor(toolCall(name, args))).toMatchObject(expected);
  });

  it.each([
    [
      "define_subagent",
      {
        name: "reviewer",
        description: "Reviews code",
        system_prompt: "Be strict",
      },
      {
        Name: "reviewer",
        Description: "Reviews code",
        systemPrompt: "Be strict",
      },
    ],
    [
      "send_message",
      { Recipient: "agent-1", Message: "Check the parser" },
      { recipient: "agent-1", message: "Check the parser" },
    ],
    [
      "manage_subagents",
      { Action: "kill", ConversationIds: ["one"] },
      { action: "kill", conversationIds: ["one"] },
    ],
    [
      "manage_subagents",
      { Action: "kill", ConversationIds: ["one"] },
      { action: "kill", conversation_ids: ["one"] },
    ],
    [
      "send_message",
      { toolSummary: "Ask for news", toolAction: "Asking" },
      { tool_summary: "Ask for news", tool_action: "Asking" },
    ],
  ])(
    "reads the arguments of %s in every spelling",
    (name, args, spelledOtherwise) => {
      expect(itemFor(toolCall(name, spelledOtherwise))).toEqual(
        itemFor(toolCall(name, args)),
      );
    },
  );

  it.each(["not json", "[]", "null", undefined])(
    "shows a call without details when its arguments are %s",
    (argumentsJson) => {
      const step = {
        type: "CORTEX_STEP_TYPE_TOOL_CALL",
        metadata: { toolCall: { name: "invoke_subagent", argumentsJson } },
      };

      expect(rolesOf([itemFor(step)])).toEqual([["Subagent"]]);
    },
  );

  it.each(["read_url", "toString"])(
    "does not take the tool %s for a subagent",
    (name) => {
      const [item] = stepsToItems([toolCall(name, {})], { asWork: true });
      expect(item).toMatchObject({ kind: "tool" });
    },
  );

  // Shape captured from Antigravity 2.43.
  it("names the one that gets a message as soon as its name is known", () => {
    const Recipient = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const step = toolCall("send_message", { Recipient, Message: "Go on" });
    const result = { payload: { recipientName: "Config Auditor" } };

    expect(itemFor(step)).toMatchObject({
      title: "Message to Subagent",
      agents: [{ id: Recipient, role: "Subagent" }],
    });
    expect(itemFor({ ...step, generic: { result } })).toMatchObject({
      title: "Message to Config Auditor",
      agents: [{ id: Recipient, role: "Config Auditor" }],
    });
  });

  it("does not take the name of a subagent for its ID", () => {
    const step = toolCall("send_message", { Recipient: "agent-1" });
    const [agent] = (itemFor(step) as SubagentItem).agents;

    expect(agent.role).toBe("agent-1");
    expect(agent.id).toBeUndefined();
  });

  // Antigravity only tells how the call itself went.
  it.each(["invoke_subagent", "send_message", "manage_subagents"])(
    "does not say how a subagent is doing after %s",
    (name) => {
      const status = "CORTEX_STEP_STATUS_DONE";
      const item = itemFor({ ...toolCall(name, {}), status }) as SubagentItem;

      expect(item.status).toBe("done");
      expect(item.agents[0].status).toBeUndefined();
    },
  );

  it("does not name a model by its number", () => {
    const step = {
      ...marker,
      invokeSubagent: {
        subagents: [{ role: "Auditor", model: "MODEL_PLACEHOLDER_M7" }],
      },
    };

    expect(itemFor(step)).toMatchObject({ agents: [{ role: "Auditor" }] });
    expect(JSON.stringify(itemFor(step))).not.toContain("PLACEHOLDER");
  });
});

describe("a window of the transcript", () => {
  const planned = {
    type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
    plannerResponse: {
      modifiedResponse: "Starting two.",
      toolCalls: ["First", "Second"].map((Role) => ({
        name: "invoke_subagent",
        argumentsJson: JSON.stringify({ Role }),
      })),
    },
  };
  const marker = { type: "CORTEX_STEP_TYPE_INVOKE_SUBAGENT" };

  it("uses the steps before it as an explanation only", () => {
    const items = stepsToItems([marker], {
      offset: 7,
      before: [planned, marker],
    });

    expect(items).toMatchObject([
      { kind: "subagent", agents: [{ role: "Second" }] },
    ]);
    expect(items).toHaveLength(1);
  });

  it("answers a request by its position when the step does not know its own", () => {
    const step = {
      status: "CORTEX_STEP_STATUS_WAITING",
      metadata: { sourceTrajectoryStepInfo: { trajectoryId: "traj-1" } },
      requestedInteraction: {
        permission: { resource: { action: "read_url" } },
      },
    };
    const stepIndexOf = (item?: TranscriptItem) =>
      item?.kind === "approval" &&
      buildInteraction(item.request.id, { optionId: "allow" }).stepIndex;

    expect(
      stepIndexOf(
        stepsToItems([marker, step], { offset: 22, before: [planned] })[1],
      ),
    ).toBe(23);
    expect(stepIndexOf(stepsToItems([marker, step])[1])).toBe(1);
  });
});
