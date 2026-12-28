import { describe, expect, it } from "vitest";
import type { ApprovalRequest } from "../../contract/index.js";
import { askedWords, finishedWords } from "../words.js";

const request = (more: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: "r1",
  kind: "command",
  title: "Run this command?",
  subject: "pnpm test",
  options: [
    { id: "no", intent: "deny", label: "Reject" },
    { id: "yes", intent: "allow", label: "Approve" },
  ],
  ...more,
});

const ask = (more?: Partial<ApprovalRequest>) => {
  const { title, body } = askedWords(request(more));
  return `${title}: ${body}`;
};

const SKIP = { id: "skip", intent: "deny", label: "Skip" } as const;

describe("an agent that asks", () => {
  it("needs approval for a command or a tool", () => {
    expect(ask()).toBe("Porta needs approval: pnpm test");
    expect(
      ask({
        kind: "tool",
        title: "Allow web access to:",
        subject: "example.com",
      }),
    ).toBe("Porta needs approval: example.com");
  });

  it("needs access to a file, which is named without its beginning", () => {
    const file = { kind: "file_access", subject: "file:///app/src/App.tsx" };
    expect(ask(file as Partial<ApprovalRequest>)).toBe(
      "Porta needs file access: /app/src/App.tsx",
    );
  });

  it("needs an answer to a question", () => {
    const question = { id: "0", text: "Which store?", options: [] };
    expect(
      ask({
        kind: "question",
        title: "Input requested",
        subject: undefined,
        options: [SKIP],
        questions: [{ ...question, multiSelect: false, allowsText: true }],
      }),
    ).toBe("Porta needs your answer: Which store?");
  });

  it("needs an answer when Porta has no button for it", () => {
    const title = "Antigravity is waiting for your answer:";
    expect(ask({ kind: "tool", title, options: [] })).toBe(
      "Porta needs your answer: pnpm test",
    );
    expect(ask({ kind: "tool", title, options: [], subject: "" })).toBe(
      "Porta needs your answer: Antigravity is waiting for your answer",
    );
    expect(
      ask({ title: "Codex asks for a secret", kind: "tool", options: [SKIP] }),
    ).toBe("Porta needs your answer: pnpm test");
  });

  it("says something also without a subject", () => {
    const subject = undefined;
    expect(ask({ subject })).toBe(
      "Porta needs approval: Approve or reject a command.",
    );
    const title = "Change these files?";
    expect(ask({ kind: "file_change", title, subject })).toBe(
      "Porta needs approval: Change these files?",
    );
  });

  it("has its own name in a thread", () => {
    expect(askedWords(request(), "Codex").title).toBe("Codex needs approval");
  });
});

describe("an agent that is done", () => {
  it("repeats what it has said last, in one line", () => {
    expect(finishedWords("Build", "Build completed.\n\nI updated it. ")).toEqual(
      {
        title: "Porta job finished",
        body: "Build completed. I updated it.",
      },
    );
    expect(finishedWords("Build", "Done.", "Codex").title).toBe(
      "Codex job finished",
    );
  });

  it("can have said nothing", () => {
    expect(finishedWords("Build").body).toBe("Build is now idle.");
    expect(finishedWords("", " \n").body).toBe(
      "The current session is now idle.",
    );
  });
});

describe("a long text", () => {
  it("is cut, because a notification shows only its beginning", () => {
    const [command, reply] = ["x".repeat(120), "x".repeat(180)];
    expect(askedWords(request({ subject: command })).body).toBe(command);
    expect(askedWords(request({ subject: `${command}x` })).body).toBe(
      `${command.slice(1)}...`,
    );
    expect(finishedWords("Build", reply).body).toBe(reply);
    expect(finishedWords("Build", `${reply}x`).body).toBe(
      `${reply.slice(1)}...`,
    );
  });

  it("is not cut through an emoji, which would show up as a question mark", () => {
    const text = `${"x".repeat(178)}😀 and more`;
    expect(finishedWords("Build", text).body).toBe(`${"x".repeat(178)}...`);
  });
});
