import { describe, expect, it } from "vitest";
import type { ApprovalRequest } from "../../../contract/index.js";
import {
  InvalidApprovalError,
  buildInteraction,
  requestPosition,
} from "../approvals.js";
import { stepsToItems } from "../items.js";

const PATH = "file:///work/porta/src/a.ts";
const TARGET = { trajectoryId: "traj-1", stepIndex: 12 };

/** What a client gets for a waiting step. */
function requestFor(step: Record<string, unknown>): ApprovalRequest {
  const [item] = stepsToItems([
    {
      status: "CORTEX_STEP_STATUS_WAITING",
      metadata: { sourceTrajectoryStepInfo: TARGET },
      ...step,
    },
  ]);
  const request =
    item.kind === "approval"
      ? item.request
      : item.kind === "command"
        ? item.approval
        : undefined;
  if (!request) throw new Error(`Expected a request, got ${item.kind}`);
  return request;
}

function idFor(step: Record<string, unknown>): string {
  return requestFor(step).id;
}

/** Clicks the button with this label. */
function choose(step: Record<string, unknown>, label: string) {
  const { id, options } = requestFor(step);
  const option = options.find((offered) => offered.label === label);
  return buildInteraction(id, { optionId: option?.id });
}

const fileAccess = {
  viewFile: { filePermissionRequest: { absolutePathUri: PATH } },
};
const webAccess = (target = "example.com") => ({
  requestedInteraction: {
    permission: { resource: { action: "read_url", target } },
  },
});
const command = {
  type: "CORTEX_STEP_TYPE_RUN_COMMAND",
  runCommand: { proposedCommandLine: "npm install" },
};
const question = (...questions: unknown[]) => ({
  type: "CORTEX_STEP_TYPE_ASK_QUESTION",
  askQuestion: { questions },
});

const store = {
  question: "Which store?",
  options: [
    { id: "a", text: "SQLite" },
    { id: "b", text: "Other" },
  ],
};
const languages = {
  question: "Which languages?",
  options: [{ id: "de", text: "German" }, { text: "French" }],
  isMultiSelect: true,
};
const freeText = { question: "What else?" };

describe("answers to a permission", () => {
  it.each([
    ["Deny", { allow: false, scope: 0 }],
    ["Allow for this conversation", { allow: true, scope: 2 }],
    ["Allow once", { allow: true, scope: 1 }],
  ])("passes on %s for file access", (label, answer) => {
    expect(choose(fileAccess, label)).toEqual({
      ...TARGET,
      filePermission: { ...answer, absolutePathUri: PATH },
    });
  });

  it.each([
    ["web access", webAccess(), "Allow", "Deny"],
    ["a command", command, "Allow", "Deny"],
    [
      "file access without a scope",
      {
        requestedInteraction: {
          permission: { resource: { action: "read_file", target: PATH } },
        },
      },
      "Allow",
      "Deny",
    ],
  ])("passes on both choices for %s", (_name, step, allow, deny) => {
    expect(choose(step, allow)).toEqual({
      ...TARGET,
      permission: { allow: true },
    });
    expect(choose(step, deny)).toEqual({
      ...TARGET,
      permission: { allow: false },
    });
  });
});

describe("answers to a question", () => {
  it("repeats the native question next to each answer", () => {
    const response = {
      answers: [
        { questionId: "2", optionIds: [], text: " Nothing \n" },
        { questionId: "0", optionIds: ["b"], text: "DuckDB" },
        { questionId: "1", optionIds: ["de", "French"] },
      ],
    };

    expect(
      buildInteraction(idFor(question(store, languages, freeText)), response),
    ).toEqual({
      ...TARGET,
      askQuestion: {
        cancelled: false,
        responses: [
          { ...store, selectedOptionIds: ["b"], writeInResponse: "DuckDB" },
          { ...languages, selectedOptionIds: ["de", "French"] },
          { ...freeText, selectedOptionIds: [], writeInResponse: "Nothing" },
        ],
      },
    });
  });

  it("marks every question as skipped", () => {
    const step = question(store, freeText);
    const interaction = {
      ...TARGET,
      askQuestion: {
        cancelled: false,
        responses: [
          { ...store, selectedOptionIds: [], skipped: true },
          { ...freeText, selectedOptionIds: [], skipped: true },
        ],
      },
    };

    expect(choose(step, "Skip")).toEqual(interaction);
  });

  it("does not send back an earlier answer", () => {
    const id = idFor(
      question({ ...store, selectedOptionIds: ["b"], writeInResponse: "Old" }),
    );
    const responses = "askQuestion.responses";

    expect(
      buildInteraction(id, {
        answers: [{ questionId: "0", optionIds: ["a"] }],
      }),
    ).toHaveProperty(responses, [{ ...store, selectedOptionIds: ["a"] }]);
    expect(buildInteraction(id, { optionId: "skip" })).toHaveProperty(
      responses,
      [{ ...store, selectedOptionIds: [], skipped: true }],
    );
  });
});

describe("the ID of a request", () => {
  it("stays the same while the step is polled, and does not need escaping", () => {
    const step = question({ ...store, question: "Größe > 1? ✓" });

    expect(idFor(step)).toBe(idFor(structuredClone(step)));
    expect(idFor(step)).toMatch(/^[\w-]+$/);
    expect(buildInteraction(idFor(step), { optionId: "skip" })).toMatchObject({
      askQuestion: { responses: [{ question: "Größe > 1? ✓" }] },
    });
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["another page", webAccess("example.com"), webAccess("example.org")],
    [
      "another command",
      command,
      { ...command, runCommand: { proposedCommandLine: "npm publish" } },
    ],
    [
      "the command in another folder",
      { ...command, runCommand: { proposedCommandLine: "make", cwd: "/a" } },
      { ...command, runCommand: { proposedCommandLine: "make", cwd: "/b" } },
    ],
    [
      "more than to read the file",
      fileAccess,
      {
        viewFile: {
          filePermissionRequest: {
            absolutePathUri: PATH,
            action: "write_file",
          },
        },
      },
    ],
    ["another question", question(store), question(languages)],
  ])("changes when the same step asks for %s", (_name, one, other) => {
    expect(idFor(one)).not.toBe(idFor(other));
  });

  it("changes when another step asks for the same in its place", () => {
    const at = (createdAt: string) => ({
      ...command,
      metadata: { sourceTrajectoryStepInfo: TARGET, createdAt },
    });
    expect(idFor(at("2026-07-01T10:00:00Z"))).not.toBe(
      idFor(at("2026-07-01T10:05:00Z")),
    );
  });

  it("does not change when a question is answered", () => {
    const answered = question({ ...store, selectedOptionIds: ["a"] });
    expect(requestFor(answered).detail).toBe("Answered: SQLite");
    expect(idFor(answered)).toBe(idFor(question(store)));
  });

  const TARGET_IN_CHAT = { ...TARGET, position: 12 };
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");

  it("is read for what it says", () => {
    const id = encode({ ...TARGET_IN_CHAT, answer: "permission" });
    expect(requestPosition(id)).toBe(12);
    expect(buildInteraction(id, { optionId: "allow" })).toMatchObject(TARGET);
  });

  it.each([
    ["missing", undefined],
    ["a number", 7],
    ["empty", ""],
    ["no JSON", "not-an-id"],
    ["cut off", idFor(fileAccess).slice(0, 40)],
    ["null", encode(null)],
    ["a list", encode([TARGET_IN_CHAT])],
    ["without a kind of answer", encode(TARGET_IN_CHAT)],
    [
      "with an unknown kind of answer",
      encode({ ...TARGET_IN_CHAT, answer: "constructor" }),
    ],
    [
      "without a trajectory",
      encode({ stepIndex: 12, position: 12, answer: "permission" }),
    ],
    [
      "with an empty trajectory",
      encode({ ...TARGET_IN_CHAT, trajectoryId: "", answer: "permission" }),
    ],
    [
      "without a step",
      encode({ trajectoryId: "traj-1", position: 12, answer: "permission" }),
    ],
    [
      "with a step that is no number",
      encode({ ...TARGET_IN_CHAT, stepIndex: "12", answer: "permission" }),
    ],
    [
      "without a place in the conversation",
      encode({ ...TARGET, answer: "permission" }),
    ],
    ["without a path", encode({ ...TARGET_IN_CHAT, answer: "filePermission" })],
    ["without questions", encode({ ...TARGET_IN_CHAT, answer: "askQuestion" })],
    [
      "with a broken question",
      encode({ ...TARGET_IN_CHAT, answer: "askQuestion", questions: [null] }),
    ],
    [
      "with broken options",
      encode({
        ...TARGET_IN_CHAT,
        answer: "askQuestion",
        questions: [{ options: [null] }],
      }),
    ],
    [
      "with options that are no list",
      encode({
        ...TARGET_IN_CHAT,
        answer: "askQuestion",
        questions: [{ options: "a" }],
      }),
    ],
  ])("is refused when it is %s", (_name, id) => {
    // Each fits one kind of request, so the ID alone is the reason.
    for (const response of [
      { optionId: "allow" },
      { optionId: "once" },
      { optionId: "skip" },
    ]) {
      expect(
        () => buildInteraction(id, response),
        JSON.stringify(response),
      ).toThrow(InvalidApprovalError);
    }
  });
});

describe("a response that does not fit", () => {
  const permissions: [string, Record<string, unknown>][] = [
    ["file access", fileAccess],
    ["web access", webAccess()],
    ["a command", command],
  ];
  const answer = (...answers: unknown[]) => ({ answers });

  it.each(permissions)("is refused for %s", (_name, step) => {
    const id = idFor(step);

    for (const response of [
      undefined,
      null,
      "allow",
      {},
      { optionId: "unknown" },
      { optionId: ["allow"] },
      { optionId: "skip" },
      answer({ questionId: "0", optionIds: ["allow"] }),
    ]) {
      expect(
        () => buildInteraction(id, response),
        JSON.stringify(response),
      ).toThrow(InvalidApprovalError);
    }
  });

  it("does not take the choices of another kind of permission", () => {
    expect(() =>
      buildInteraction(idFor(fileAccess), { optionId: "allow" }),
    ).toThrow(InvalidApprovalError);
    expect(() =>
      buildInteraction(idFor(command), { optionId: "once" }),
    ).toThrow(InvalidApprovalError);
  });

  it.each([
    ["nothing", undefined],
    ["a choice for a permission", { optionId: "allow" }],
    ["no answers", {}],
    ["too few answers", answer({ questionId: "0", optionIds: ["a"] })],
    [
      "too many answers",
      answer(
        { questionId: "0", optionIds: ["a"] },
        { questionId: "1", optionIds: ["de"] },
        { questionId: "2", optionIds: [], text: "More" },
      ),
    ],
    [
      "two answers to one question",
      answer(
        { questionId: "0", optionIds: ["a"] },
        { questionId: "0", optionIds: ["b"] },
      ),
    ],
    [
      "an answer to an unknown question",
      answer(
        { questionId: "0", optionIds: ["a"] },
        { questionId: "9", optionIds: ["de"] },
      ),
    ],
    [
      "an unknown option",
      answer(
        { questionId: "0", optionIds: ["z"] },
        { questionId: "1", optionIds: ["de"] },
      ),
    ],
    [
      "two options where one is allowed",
      answer(
        { questionId: "0", optionIds: ["a", "b"] },
        { questionId: "1", optionIds: ["de"] },
      ),
    ],
    [
      "no choice and blank text",
      answer(
        { questionId: "0", optionIds: [], text: " " },
        { questionId: "1", optionIds: ["de"] },
      ),
    ],
    [
      "options that are no list",
      answer(
        { questionId: "0", optionIds: "a" },
        { questionId: "1", optionIds: ["de"] },
      ),
    ],
    [
      "an answer that is no object",
      answer(null, { questionId: "1", optionIds: ["de"] }),
    ],
  ])("is refused for a question with %s", (_name, response) => {
    expect(() =>
      buildInteraction(idFor(question(store, languages)), response),
    ).toThrow(InvalidApprovalError);
  });
});
