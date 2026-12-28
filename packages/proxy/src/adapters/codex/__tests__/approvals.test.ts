import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { toApproval } from "../approvals.js";
import type { FileChange, ServerRequest } from "../protocol.js";

const approval = (
  method: string,
  params: object,
  { shared = false, changes = [] as FileChange[] } = {},
) =>
  toApproval(
    { id: 1, method, params: { threadId: "t1", ...params } } as ServerRequest,
    changes,
    shared,
  );

/** The result for each option, in the order the human sees them. */
const results = (pending: ReturnType<typeof approval>) =>
  pending?.request.options.map(({ id, label }) => [
    label,
    pending.resultFor({ optionId: id }),
  ]);

const answer = (questionId: string, optionIds: string[], text?: string) => ({
  questionId,
  optionIds,
  text,
});

describe("permissions", () => {
  const permissions = {
    network: { enabled: true },
    fileSystem: {
      entries: [
        { access: "write", path: { type: "path", path: "/work/other" } },
        {
          access: "read",
          path: { type: "glob_pattern", pattern: "/etc/*.conf" },
        },
      ],
    },
  };
  const pending = approval("item/permissions/requestApproval", {
    cwd: "/work/porta",
    reason: "It needs the other project.",
    permissions,
  });

  it("are listed in full", () => {
    expect(pending?.request).toMatchObject({
      subject: "use the network, write /work/other, read /etc/*.conf",
      detail: "It needs the other project.",
    });
  });

  it("are given for the turn, for the session, or not at all", () => {
    expect(results(pending)).toEqual([
      ["Deny", { permissions: {}, scope: "turn" }],
      ["Allow Once", { permissions, scope: "turn" }],
      ["Allow This Turn", { permissions, scope: "session" }],
    ]);
  });
});

describe("a change of files", () => {
  const ask = (changes: FileChange[]) =>
    approval(
      "item/fileChange/requestApproval",
      { itemId: "call-1", reason: "It is outside the project." },
      { changes },
    )?.request;
  const change = (path: string, diff: string): FileChange => ({
    path,
    kind: { type: "add" },
    diff,
  });

  it("names a single file only once", () => {
    expect(ask([change("/work/other/a.ts", "one\ntwo\n")])).toMatchObject({
      title: "Change this file?",
      subject: "/work/other/a.ts (new)",
      detail: "It is outside the project.\n+ one\n+ two",
    });
  });

  it("says when a file is lost to one that Codex adds or moves", () => {
    const here = fileURLToPath(import.meta.url);
    const update = (path: string, move_path: string | null): FileChange => ({
      path,
      kind: { type: "update", move_path },
      diff: "",
    });
    const cases: [FileChange, string][] = [
      [change(here, ""), `${here} (replace)`],
      [update("/work/a.ts", here), `/work/a.ts → ${here} (replace)`],
      [update(here, "/work/b.ts"), `${here} → /work/b.ts`],
      [update(here, null), here],
    ];
    for (const [one, subject] of cases)
      expect(ask([one])?.subject).toBe(subject);
  });

  it("does not become longer with every file", () => {
    const changes = Array.from({ length: 50 }, (_, index) =>
      change(`/work/other/${index}.ts`, "x\n".repeat(5_000)),
    );
    const { detail } = ask(changes)!;
    expect(detail!.length).toBeLessThan(21_000);
    expect(detail).toContain("Porta left out");
  });
});

describe("a command", () => {
  it("shows the host when it is about the network", () => {
    const pending = approval("item/commandExecution/requestApproval", {
      command: "/bin/bash -lc 'curl example.com'",
      networkApprovalContext: { host: "example.com", protocol: "https" },
    });
    expect(pending?.request).toMatchObject({
      title: "Let this command connect to example.com?",
      subject: "curl example.com",
    });
  });

  it("shows what else it could do", () => {
    const pending = approval("item/commandExecution/requestApproval", {
      command: "npm test",
      reason: "It needs the cache.",
      additionalPermissions: {
        network: { enabled: true },
        fileSystem: { read: null, write: ["/home/dev/.npm"] },
      },
    });
    expect(pending?.request.detail).toBe(
      "It needs the cache.\nThis also lets it use the network, write /home/dev/.npm.",
    );
  });

  it("takes no answer that was not offered", () => {
    const pending = approval("item/commandExecution/requestApproval", {
      command: "ls",
    });
    for (const response of [
      { optionId: "allow-longer" },
      { optionId: "constructor" },
      { answers: [] },
    ]) {
      expect(() => pending?.resultFor(response)).toThrow(
        "Choose one of the offered options.",
      );
    }
  });
});

describe("questions", () => {
  const questions = [
    {
      id: "store",
      question: "Which store?",
      isOther: true,
      isSecret: false,
      options: [{ label: "Files", description: "Plain files" }],
    },
    {
      id: "why",
      question: "Why?",
      isOther: false,
      isSecret: false,
      options: null,
    },
  ];
  const pending = approval("item/tool/requestUserInput", { questions });

  it("take an option or text", () => {
    expect(pending?.request.questions).toEqual([
      {
        id: "store",
        text: "Which store?",
        options: [{ id: "Files", label: "Files", description: "Plain files" }],
        multiSelect: false,
        allowsText: true,
      },
      {
        id: "why",
        text: "Why?",
        options: [],
        multiSelect: false,
        allowsText: true,
      },
    ]);
    const answers = [
      answer("store", ["Files"]),
      answer("why", [], "It is simple."),
    ];
    expect(pending?.resultFor({ answers })).toEqual({
      answers: {
        store: { answers: ["Files"] },
        why: { answers: ["user_note: It is simple."] },
      },
    });
  });

  it("can be skipped, but not answered in part", () => {
    expect(pending?.resultFor({ optionId: "skip" })).toEqual({ answers: {} });
    expect(results(pending)).toEqual([["Skip", { answers: {} }]]);
    expect(() =>
      pending?.resultFor({ answers: [answer("store", ["Files"])] }),
    ).toThrow("Answer every question, or skip them.");
  });

  it("never ask for a secret, because the thread would keep it", () => {
    const secret = approval("item/tool/requestUserInput", {
      questions: [
        {
          id: "key",
          question: "API key?",
          isOther: true,
          isSecret: true,
          options: null,
        },
      ],
    });
    expect(secret?.request).toMatchObject({
      kind: "tool",
      subject: "API key?",
    });
    expect(secret?.request.questions).toBeUndefined();
    expect(results(secret)).toEqual([["Skip", { answers: {} }]]);
  });
});

describe("an MCP server", () => {
  const useTool = {
    mode: "form",
    message: "Allow notes to run delete_note?",
    requestedSchema: { type: "object", properties: {} },
    _meta: {
      codex_approval_kind: "mcp_tool_call",
      persist: ["session", "always"],
      tool_name: "delete_note",
      tool_params: { id: 7 },
    },
  };

  it("can offer a tool for longer than one call", () => {
    const pending = approval("mcpServer/elicitation/request", useTool);
    expect(pending?.request).toMatchObject({
      kind: "tool",
      title: "Allow notes to run delete_note?",
      subject: "delete_note",
      detail: '{\n  "id": 7\n}',
    });
    expect(results(pending)).toEqual([
      ["Deny", { action: "decline", content: null, _meta: null }],
      ["Allow Once", { action: "accept", content: {}, _meta: null }],
      [
        "Allow This Turn",
        { action: "accept", content: {}, _meta: { persist: "session" } },
      ],
    ]);
  });

  it("can keep that permission when another client has the session open", () => {
    const method = "mcpServer/elicitation/request";
    const own = approval(method, useTool);
    const shared = approval(method, useTool, { shared: true });
    expect(shared?.request.options.map(({ label }) => label)).toEqual([
      "Deny",
      "Allow Once",
      "Allow This Session",
    ]);
    const answer = { optionId: "allow-longer" };
    expect(shared?.resultFor(answer)).toEqual(own?.resultFor(answer));
  });

  it("gets the values of its form in their own types", () => {
    const pending = approval("mcpServer/elicitation/request", {
      mode: "form",
      message: "Order",
      requestedSchema: {
        type: "object",
        required: ["size", "count"],
        properties: {
          size: { type: "string", title: "Size", enum: ["S", "M"] },
          count: { type: "integer", title: "Count" },
          gift: { type: "boolean", title: "Gift wrap" },
          note: { type: "string", title: "Note", description: "Anything else" },
          tags: {
            type: "array",
            items: { anyOf: [{ const: "x", title: "Express" }] },
          },
        },
      },
      _meta: null,
    });
    const respond = (count: string) =>
      pending?.resultFor({
        answers: [
          answer("size", ["1"]),
          answer("count", [], count),
          answer("gift", ["1"]),
          answer("note", ["empty"]),
          answer("tags", ["0"]),
        ],
      });

    expect(
      pending?.request.questions?.map(({ options }) => options.at(-1)?.label),
    ).toEqual(["M", undefined, "Leave empty", "Leave empty", "Leave empty"]);
    expect(respond("2")).toEqual({
      action: "accept",
      content: { size: "M", count: 2, gift: false, tags: ["x"] },
      _meta: null,
    });
    expect(() => respond("two")).toThrow('Enter a number for "Count".');
    expect(pending?.resultFor({ optionId: "skip" })).toMatchObject({
      action: "decline",
    });
  });

  it("can send the human to a page, whose address is shown", () => {
    const pending = approval("mcpServer/elicitation/request", {
      mode: "url",
      message: "Sign in",
      url: "https://example.com/login",
      _meta: null,
    });
    expect(pending?.request).toMatchObject({
      title: "Sign in",
      subject: "https://example.com/login",
    });
  });
});

it("knows nothing else", () => {
  expect(approval("item/tool/call", {})).toBeUndefined();
  expect(
    approval("mcpServer/elicitation/request", { mode: "new" }),
  ).toBeUndefined();
});
