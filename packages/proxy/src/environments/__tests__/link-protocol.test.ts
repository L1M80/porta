import { describe, expect, it, onTestFinished, vi } from "vitest";
import type {
  AdapterSession,
  RunEvent,
  RunRequest,
  RunTools,
} from "../../adapters/types.js";
import type {
  ActivityItem,
  AgentMessageItem,
  ApprovalRequest,
  CommandItem,
  FileChangeItem,
  SubagentEntry,
  SubagentItem,
  ToolItem,
} from "../../contract/index.js";
import {
  linkCalls,
  parseHello,
  parseHostMessage,
  parseRunEvent,
  parseServerMessage,
  parseVersion,
} from "../link-protocol.js";
import { ParseError, parseJson } from "../../parse.js";

const at = "2026-01-02T03:04:05.678Z";

const approval: Required<ApprovalRequest> = {
  id: "a1",
  kind: "question",
  title: "Input requested",
  subject: "touch notes.txt",
  isDirectory: false,
  detail: "The agent wants a file.",
  cwd: "/work/porta",
  options: [{ id: "yes", intent: "allow", label: "Allow" }],
  questions: [
    {
      id: "q1",
      text: "Which store?",
      options: [
        { id: "o1", label: "Files", description: "Plain", allowsText: true },
      ],
      multiSelect: false,
      allowsText: true,
      answer: { optionIds: ["o1"], text: "One per thread" },
    },
  ],
};

const message: Required<AgentMessageItem> = {
  kind: "agent_message",
  status: "done",
  createdAt: at,
  text: "",
  reasoning: "Let me see.",
  reasoningDuration: "4.7s",
  plan: "1. Read",
  error: "The model is overloaded.",
};

const command: Required<CommandItem> = {
  kind: "command",
  status: "waiting",
  createdAt: at,
  command: "git status",
  cwd: "C:\\work\\porta",
  output: "日本語 🚀\n",
  exitCode: -1,
  commandId: "c1",
  approval,
};

const fileChange: Required<FileChangeItem> = {
  kind: "file_change",
  status: "done",
  createdAt: at,
  description: "Edited notes.txt",
  operation: "edit",
  path: "/work/porta/notes.txt",
  diff: [
    { type: "hunk", text: "@@ -1 +1 @@" },
    { type: "add", text: "" },
  ],
};

const reviewer: Required<SubagentEntry> = {
  id: "agent-1",
  role: "Reviewer",
  typeName: "review",
  model: "small",
  status: "done",
  details: [
    { label: "Task", text: "Read" },
    { label: "Report", text: "It is **fine**.", isResult: true },
  ],
};

const subagent: Required<SubagentItem> = {
  kind: "subagent",
  status: "running",
  createdAt: at,
  action: "invoke",
  title: "Reviewer",
  description: "Reads the diff",
  // An older Porta knows less about the second one.
  agents: [reviewer, { role: "Helper", typeName: "review", details: [] }],
};

const tool: Required<ToolItem> = {
  kind: "tool",
  status: "done",
  createdAt: at,
  category: "search",
  summary: "Searched `x`",
};

const activity = (item: ActivityItem): RunEvent => ({
  type: "activity",
  id: "i1",
  item,
});

const events: RunEvent[] = [
  { type: "session", nativeSessionId: "s1", cwd: "/work/porta" },
  { type: "hint", text: "Codex is still busy in its other window." },
  { type: "accepted", nativeTurnId: "t1" },
  { type: "draft", offset: 3, text: "more" },
  activity(message),
  activity(command),
  activity(fileChange),
  activity(subagent),
  activity(tool),
  { type: "approval", request: approval },
  { type: "approval_closed", approvalId: "a1", response: { optionId: "yes" } },
  {
    type: "usage",
    usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, estimated: true },
  },
  {
    type: "finished",
    result: {
      status: "failed",
      text: "Half",
      error: { code: "agent_error", message: "The model is overloaded" },
      notice: "Old messages were left out.",
    },
  },
];

const session: Required<AdapterSession> = {
  nativeSessionId: "s1",
  title: "Review",
  project: { name: "porta", path: "/work/porta" },
  createdAt: at,
  updatedAt: at,
  activity: "unknown",
  snippet: "the match",
};

const request: Required<RunRequest> = {
  runId: "run_1",
  nativeSessionId: "s1",
  cwd: "/work/porta",
  context: "Codex says:\nhi",
  prompt: 'Say "hi"\n',
  images: [{ mimeType: "image/png", data: "iVBORw0KGgo=" }],
  promptId: "p1",
  access: "edit",
  unasked: true,
  finalOnly: true,
  optional: true,
  model: "large",
  effort: "xhigh",
};

const lookUp: Required<RunTools["definitions"][number]> = {
  name: "look_up",
  description: "Finds a note.\nNeeds its title.",
  inputSchema: { type: "object", properties: { title: { type: ["string"] } } },
  readOnly: true,
};

const overTheWire = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value));

describe("the link protocol", () => {
  it.each(events.map((event) => [event.type, event] as const))(
    "keeps every field of a %s event",
    (_type, event) => {
      expect(parseRunEvent(overTheWire(event))).toEqual(event);
    },
  );

  it("keeps every field of sessions and their turns", () => {
    const page = { sessions: [session], truncated: true };
    expect(linkCalls.listSessions.result(overTheWire(page), "page")).toEqual(
      page,
    );
    const history = {
      session,
      turns: [
        {
          id: "t1",
          status: "completed",
          startedAt: at,
          prompt: "Hi",
          images: [{ mimeType: "image/png", data: "AAAA" }],
          missingImages: 2,
          promptId: "p1",
          answer: "Hello",
        },
      ],
      truncated: false,
      isInUse: true,
      beside: ["t0"],
      revision: "7",
    };
    expect(
      linkCalls.readSession.result(overTheWire(history), "history"),
    ).toEqual(history);
    expect(linkCalls.readSession.result(null, "history")).toBeNull();
    const question = {
      nativeSessionId: "s1",
      limit: 20,
      unlessRevision: "7",
      withImages: true,
    };
    expect(
      linkCalls.readSession.params(overTheWire(question), "question"),
    ).toEqual(question);
  });

  it("keeps a remote model's native effort choices and variant labels", () => {
    const choices = {
      models: [
        {
          id: "Neon (High)",
          name: "Neon",
          efforts: [
            { level: "high", name: "High", model: "Neon (High)" },
            { level: "low", name: "Low", model: "Neon (Low)" },
          ],
        },
      ],
    };
    expect(linkCalls.models.result(overTheWire(choices), "models")).toEqual(
      choices,
    );
  });

  it("keeps every field of an order", () => {
    const orders = [
      { type: "start", agent: "codex", request },
      { type: "start", agent: "codex", request: { ...request, access: "ask" } },
      { type: "start", agent: "codex", request, tools: [lookUp] },
      {
        type: "recover",
        agent: "codex",
        request: {
          runId: "r",
          nativeSessionId: "s",
          nativeTurnId: "t",
          promptId: "p",
        },
      },
    ];
    for (const order of orders) {
      expect(parseServerMessage(overTheWire(order))).toEqual(order);
    }
  });

  it("keeps every field of a tool call and its answer", () => {
    const call = { type: "tool", id: 1, runId: "r1", name: "x", input: [null] };
    expect(parseHostMessage(overTheWire(call))).toEqual(call);
    const answer = { type: "tool_result", id: 1, text: "", isError: true };
    expect(parseServerMessage(overTheWire(answer))).toEqual(answer);
  });

  it.each([
    ["a name that is more than one", [{ ...lookUp, name: "read,write" }]],
    ["a name that is an option", [{ ...lookUp, name: "--all" }]],
    ["a schema that is a list", [{ ...lookUp, inputSchema: [] }]],
    ["no schema", [{ ...lookUp, inputSchema: null }]],
    ["no list", lookUp],
  ])("leaves out tools with %s, but keeps the run", (_case, tools) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const order = { type: "start", agent: "codex", request };
    expect(parseServerMessage({ ...order, tools })).toEqual(order);
    expect(warn).toHaveBeenCalledOnce();
    expect(parseServerMessage(order)).toEqual(order);
    expect(warn).toHaveBeenCalledOnce();
  });

  it.each([
    ["a chosen option", { optionId: "yes" }],
    [
      "answers",
      { answers: [{ questionId: "q1", optionIds: ["o1"], text: "both" }] },
    ],
  ])("passes on %s", (_case, response) => {
    const params = { runId: "r1", approvalId: "a1", response };
    expect(linkCalls.respond.params(overTheWire(params), "respond")).toEqual(
      params,
    );
  });

  it("drops fields that a machine has no say in", () => {
    const forged = {
      ...session,
      environmentId: "local",
      adapterId: "x",
      threadId: "th_1",
    };
    const page = linkCalls.listSessions.result(
      { sessions: [forged], truncated: false },
      "page",
    );
    expect(page.sessions).toEqual([session]);
  });

  it.each([
    ["no object", null],
    ["a list", [{ type: "draft" }]],
    ["an unknown type", { type: "constructor" }],
    ["an inherited type", { type: "toString" }],
    ["a missing field", { type: "session" }],
    ["a negative offset", { type: "draft", offset: -1, text: "" }],
    ["half an offset", { type: "draft", offset: 0.5, text: "" }],
    ["text that is a number", { type: "draft", offset: 0, text: 1 }],
    [
      "an unknown kind of activity",
      activity({ ...tool, kind: "__proto__" } as never),
    ],
    [
      "an unknown status",
      activity({ ...tool, status: "hasOwnProperty" } as never),
    ],
    [
      "an unknown status of a subagent",
      activity({
        ...subagent,
        agents: [{ ...reviewer, status: "unknown" }],
      } as never),
    ],
    ["a time that is none", activity({ ...tool, createdAt: "yesterday" })],
    ["a huge number", activity({ ...command, exitCode: JSON.parse("1e999") })],
    [
      "an unknown intent",
      {
        type: "approval",
        request: {
          ...approval,
          options: [{ id: "x", intent: "maybe", label: "Maybe" }],
        },
      },
    ],
    [
      "options that are no list",
      {
        type: "approval",
        request: {
          ...approval,
          options: { 0: approval.options[0], length: 1 },
        },
      },
    ],
    [
      "an unknown result",
      { type: "finished", result: { status: "perfect", text: "" } },
    ],
  ])("refuses an event with %s", (_case, event) => {
    expect(() => parseRunEvent(event)).toThrow(ParseError);
  });

  it("refuses access that Porta does not know", () => {
    const order = {
      type: "start",
      agent: "codex",
      request: { ...request, access: "everything" },
    };
    expect(() => parseServerMessage(order)).toThrow(
      "message.request.access must be one of: ask, edit, plan, auto, full",
    );
  });

  it("refuses an approval that was not answered", () => {
    const params = { runId: "r1", approvalId: "a1", response: {} };
    expect(() => linkCalls.respond.params(params, "respond")).toThrow(
      ParseError,
    );
  });

  it("refuses a method that is not part of the link", () => {
    for (const method of ["close", "constructor", undefined]) {
      expect(() =>
        parseServerMessage({
          type: "call",
          id: 1,
          agent: "codex",
          method,
          params: {},
        }),
      ).toThrow(ParseError);
    }
  });

  it("says where data is wrong, but never what it was", () => {
    const wrong = [
      () => parseRunEvent({ type: "draft", offset: "secret", text: "" }),
      () => parseRunEvent({ type: "secret" }),
      () => parseHostMessage({ type: "event", runId: { secret: true } }),
      () => parseJson('{"prompt": "secret', "A frame"),
    ];
    for (const parse of wrong) {
      expect(parse).toThrow(ParseError);
      expect(parse).not.toThrow(/secret/);
    }
  });

  describe("the greeting", () => {
    const agent = {
      adapterId: "codex",
      name: "Codex",
      handle: "codex",
      capabilities: {
        newSessions: true,
        searchContent: true,
        accessLevels: [
          { level: "auto", name: "Auto", description: "Rarely asks" },
        ],
      },
    };
    const hello = {
      type: "hello",
      version: 1,
      instanceId: "i-1",
      agents: [agent],
    };

    it("offers agents", () => {
      expect(parseHello(overTheWire(hello))).toEqual(hello);
    });

    // The server stores what a machine offers and shows it to people.
    it.each([
      ["a name with a line break", [{ ...agent, name: "Co\ndex" }]],
      ["an endless name", [{ ...agent, name: "x".repeat(101) }]],
      ["an ID with a path", [{ ...agent, adapterId: "../codex" }]],
      ["a handle with a space", [{ ...agent, handle: "co dex" }]],
      [
        "text instead of a flag",
        [
          {
            ...agent,
            capabilities: { ...agent.capabilities, accessLevels: "true" },
          },
        ],
      ],
      ["too many agents", Array.from({ length: 51 }, () => agent)],
    ])("refuses %s", (_case, agents) => {
      expect(() => parseHello({ ...hello, agents })).toThrow(ParseError);
    });

    it("shows its version even when the rest is from the future", () => {
      expect(
        parseVersion({ type: "hello", version: 7, agents: "elsewhere" }),
      ).toBe(7);
      expect(() => parseVersion({ version: "7" })).toThrow(ParseError);
    });
  });
});
