import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../api/client";
import { LastAnswer } from "../hooks/useApprovalResponse";
import { ApprovalCard } from "../components/ApprovalCard";
import type {
  ApprovalOption,
  ApprovalQuestion,
  ApprovalRequest,
  ItemStatus,
} from "../contract";

const deny: ApprovalOption = { id: "deny", intent: "deny", label: "Deny" };
const allow: ApprovalOption = { id: "allow", intent: "allow", label: "Allow" };
/** For a request that can also be allowed for longer. */
const choices = (no: string, yes: string): ApprovalOption[] => [
  { ...deny, label: no },
  { ...allow, label: `${yes} Once` },
  {
    id: "allow-longer",
    intent: "allow",
    label: `${yes} This Conversation`,
  },
];

const fileRequest: ApprovalRequest = {
  id: "file-1",
  kind: "file_access",
  title: "Allow write access to this path:",
  subject: "file:///work/porta/src/App.tsx",
  detail: "outside workspace",
  options: choices("Deny", "Allow"),
};

const toolRequest: ApprovalRequest = {
  id: "tool-1",
  kind: "tool",
  title: "Allow web access to:",
  subject: "example.com",
  detail: "Read URL content (read_url(*))",
  options: [deny, allow],
};

const commandRequest: ApprovalRequest = {
  id: "command-1",
  kind: "command",
  title: "Run this command?",
  subject: "git push",
  cwd: "/work/porta",
  options: [
    { ...deny, label: "Reject" },
    { ...allow, label: "Approve" },
  ],
};

it("does not let a second tap approve a different agent's request", async () => {
  const first = vi.fn();
  const second = vi.fn();
  const now = vi.spyOn(performance, "now").mockReturnValue(1000);
  try {
    render(
      <LastAnswer.Provider value={{ current: null }}>
        <ApprovalCard
          request={commandRequest}
          status="waiting"
          onRespond={first}
        />
        <ApprovalCard
          request={commandRequest}
          status="waiting"
          onRespond={second}
        />
      </LastAnswer.Provider>,
    );
    await userEvent.click(screen.getAllByText("Approve")[1]);
    now.mockReturnValue(1200);
    await userEvent.click(screen.getByText("Approve"));
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
    now.mockReturnValue(1600);
    await userEvent.click(screen.getByText("Approve"));
    expect(first).toHaveBeenCalledOnce();
  } finally {
    now.mockRestore();
  }
});

const changeRequest: ApprovalRequest = {
  id: "change-1",
  kind: "file_change",
  title: "Apply this change?",
  options: [deny, allow],
};

const permissionRequests = [
  fileRequest,
  toolRequest,
  commandRequest,
  changeRequest,
];

function question(overrides: Partial<ApprovalQuestion> = {}): ApprovalQuestion {
  return {
    id: "0",
    text: "Pick one",
    options: [
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
    ],
    multiSelect: false,
    allowsText: false,
    ...overrides,
  };
}

function questionRequest(...questions: ApprovalQuestion[]): ApprovalRequest {
  return {
    id: "question-1",
    kind: "question",
    title: "Input requested",
    options: [{ id: "skip", intent: "deny", label: "Skip" }],
    questions,
  };
}

/** `update` shows the card with what the server says next. */
function renderCard(request: ApprovalRequest, status: ItemStatus = "waiting") {
  const onRespond = vi.fn().mockResolvedValue(undefined);
  const card = (next: ApprovalRequest, nextStatus: ItemStatus) => (
    <ApprovalCard request={next} status={nextStatus} onRespond={onRespond} />
  );
  const { rerender } = render(card(request, status));
  return {
    onRespond,
    update: (next: ApprovalRequest, nextStatus: ItemStatus = "waiting") =>
      rerender(card(next, nextStatus)),
  };
}

const button = (name: string) => screen.getByRole("button", { name });
const textField = () =>
  screen.queryByRole("textbox", { name: "Custom answer" });

const card = () => document.querySelector(".step-card")!;
/** The label and the classes of every button that answers the request. */
const buttons = () =>
  [...document.querySelectorAll(".step-card-actions button")].map(
    ({ className, textContent }) => [textContent, className],
  );

afterEach(() => {
  vi.useRealTimers();
});

describe("ApprovalCard for permissions", () => {
  it("shows what is asked, for what and why", () => {
    renderCard({ ...toolRequest, isDirectory: true });

    expect(card()).toHaveTextContent(
      "Allow web access to: example.com (directory)",
    );
    expect(card()).toHaveTextContent("Read URL content (read_url(*))");
  });

  it("shows which command waits, where it runs and why the agent asks", () => {
    renderCard({ ...commandRequest, detail: "Needs network access" });

    expect(screen.getByText("git push")).toBeInTheDocument();
    expect(screen.getByText("/work/porta")).toBeInTheDocument();
    expect(screen.getByText("Needs network access")).toBeInTheDocument();
    expect(screen.getByText("Waiting for approval")).toBeInTheDocument();
  });

  it("says when a command asks for more than to be run", () => {
    const title = "Run this command outside the sandbox?";
    renderCard({ ...commandRequest, title });

    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.queryByText("Waiting for approval")).toBeNull();
  });

  it.each([
    [fileRequest, "Deny", "deny"],
    [fileRequest, "Allow Once", "allow"],
    [fileRequest, "Allow This Conversation", "allow-longer"],
    [toolRequest, "Deny", "deny"],
    [toolRequest, "Allow", "allow"],
    [commandRequest, "Reject", "deny"],
    [commandRequest, "Approve", "allow"],
    [changeRequest, "Deny", "deny"],
  ])("answers $kind with the option %s", async (request, label, optionId) => {
    const { onRespond } = renderCard(request);

    await userEvent.click(button(label));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({ optionId });
    expect(buttons()).toEqual([]);
  });

  it("keeps the server's order and marks the last option that allows", () => {
    const { update } = renderCard(fileRequest);
    expect(buttons()).toEqual([
      ["Deny", "approve-btn file-permission-btn deny"],
      ["Allow Once", "approve-btn file-permission-btn allow-once"],
      [
        "Allow This Conversation",
        "approve-btn file-permission-btn allow-conversation",
      ],
    ]);

    update(commandRequest);
    expect(buttons()).toEqual([
      ["Reject", "approve-btn command-action-btn reject"],
      ["Approve", "approve-btn command-action-btn approve"],
    ]);

    update({ ...commandRequest, options: choices("Reject", "Approve") });
    expect(buttons()).toEqual([
      ["Reject", "approve-btn command-action-btn reject"],
      ["Approve Once", "approve-btn file-permission-btn allow-once"],
      ["Approve This Conversation", "approve-btn command-action-btn approve"],
    ]);
  });

  it("shows all of a long path and of a long command", () => {
    const longPath = `file:///work/${"nested/".repeat(10)}main.ts`;
    const longCommand = `rm -rf ${longPath}`;
    renderCard({ ...fileRequest, subject: longPath });
    renderCard({ ...commandRequest, subject: longCommand });

    expect(screen.getByText(longPath)).toBeInTheDocument();
    expect(screen.getByText(longCommand)).toBeInTheDocument();
  });

  it("keeps the lines of a change that somebody has to approve", () => {
    const detail = "  import x;\n- old();\n+ renamed();";
    renderCard({ ...changeRequest, detail });

    expect(document.querySelector("pre")?.textContent).toBe(detail);
  });

  it("shows in its color that the answer is on its way", async () => {
    renderCard(fileRequest);
    expect(card()).toHaveClass("cmd-wait");

    await userEvent.click(button("Allow Once"));

    expect(card()).toHaveClass("cmd-ok");
  });

  it("says how a request ended that nobody could answer", () => {
    renderCard({ ...toolRequest, options: [] }, "canceled");

    expect(card()).toHaveClass("cmd-fail");
    expect(screen.getByText("Canceled")).toBeInTheDocument();
  });

  it("offers buttons again for the next request on the same card", async () => {
    const { onRespond, update } = renderCard(toolRequest);
    await userEvent.click(button("Allow"));

    update({ ...toolRequest, id: "tool-2", subject: "example.org" });
    await userEvent.click(button("Deny"));

    expect(onRespond).toHaveBeenLastCalledWith({ optionId: "deny" });
  });

  it("asks again when the answer had no effect", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    renderCard(toolRequest);
    await act(async () => button("Allow").click());
    act(() => vi.advanceTimersByTime(5_000));
    expect(buttons()).toHaveLength(0);
    act(() => vi.advanceTimersByTime(5_000));
    expect(buttons()).toHaveLength(2);
  });
});

describe("ApprovalCard for questions", () => {
  it("sends the chosen option", async () => {
    const { onRespond } = renderCard(questionRequest(question()));

    await userEvent.click(screen.getByText("Alpha"));
    await userEvent.click(screen.getByText("Beta"));
    await userEvent.click(button("Submit"));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      answers: [{ questionId: "0", optionIds: ["b"] }],
    });
    expect(buttons()).toEqual([]);
    // The answer stays, but nobody can change it any more.
    const beta = screen.getByText("Beta").closest("button");
    expect(beta).toBeDisabled();
    expect(beta).toHaveAttribute("aria-pressed", "true");
  });

  it("skips", async () => {
    const { onRespond } = renderCard(questionRequest(question()));

    await userEvent.click(screen.getByText("Alpha"));
    await userEvent.click(button("Skip"));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({ optionId: "skip" });
  });

  it("wants an answer to every question", async () => {
    const { onRespond } = renderCard(
      questionRequest(
        question(),
        question({ id: "1", text: "Name it", options: [], allowsText: true }),
      ),
    );
    expect(button("Submit")).toBeDisabled();

    await userEvent.click(screen.getByText("Beta"));
    await userEvent.type(textField()!, "  ");
    expect(button("Submit")).toBeDisabled();

    await userEvent.type(textField()!, "Porta ");
    await userEvent.click(button("Submit"));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      answers: [
        { questionId: "0", optionIds: ["b"] },
        { questionId: "1", optionIds: [], text: "Porta" },
      ],
    });
  });

  it("takes several options where the question allows it", async () => {
    const { onRespond } = renderCard(
      questionRequest(question({ multiSelect: true })),
    );

    await userEvent.click(screen.getByText("Alpha"));
    await userEvent.click(screen.getByText("Beta"));
    await userEvent.click(screen.getByText("Alpha"));
    await userEvent.click(screen.getByText("Alpha"));
    await userEvent.click(button("Submit"));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      answers: [{ questionId: "0", optionIds: ["b", "a"] }],
    });
  });

  it("asks for text only while an option that takes text is chosen", async () => {
    const { onRespond } = renderCard(
      questionRequest(
        question({
          options: [
            { id: "a", label: "Alpha" },
            { id: "other", label: "Other", allowsText: true },
          ],
        }),
      ),
    );
    expect(textField()).not.toBeInTheDocument();

    await userEvent.click(screen.getByText("Other"));
    await userEvent.type(textField()!, "Gamma");
    await userEvent.click(screen.getByText("Alpha"));
    expect(textField()).not.toBeInTheDocument();

    await userEvent.click(button("Submit"));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      answers: [{ questionId: "0", optionIds: ["a"] }],
    });
  });

  it("sends the text of an option that takes text", async () => {
    const { onRespond } = renderCard(
      questionRequest(
        question({
          options: [{ id: "other", label: "Other", allowsText: true }],
        }),
      ),
    );

    await userEvent.click(screen.getByText("Other"));
    await userEvent.type(textField()!, "Gamma");
    await userEvent.click(button("Submit"));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      answers: [{ questionId: "0", optionIds: ["other"], text: "Gamma" }],
    });
  });

  it("lets the reader take back a choice and answer in words", async () => {
    const { onRespond } = renderCard(
      questionRequest(question({ allowsText: true })),
    );

    await userEvent.click(screen.getByText("Alpha"));
    await userEvent.click(screen.getByText("Alpha"));
    expect(button("Submit")).toBeDisabled();

    await userEvent.type(textField()!, "Neither");
    await userEvent.click(button("Submit"));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      answers: [{ questionId: "0", optionIds: [], text: "Neither" }],
    });
    expect(textField()).toHaveValue("Neither");
    expect(textField()).toBeDisabled();
  });

  it("explains options and shows the answer that was given", () => {
    renderCard(
      {
        ...questionRequest(
          question({
            options: [
              { id: "a", label: "Alpha", description: "The first one" },
            ],
            allowsText: true,
          }),
        ),
        detail: "Answered: Alpha",
        options: [],
      },
      "done",
    );

    expect(screen.getByText("The first one")).toBeInTheDocument();
    expect(screen.getByText("Answered: Alpha")).toBeInTheDocument();
    expect(textField()).not.toBeInTheDocument();
  });
});

describe("ApprovalCard for every kind", () => {
  const requests = [...permissionRequests, questionRequest(question())];
  const denial = ({ options }: ApprovalRequest) => button(options[0].label);

  it.each(requests)(
    "lets the reader try again after a failed answer to $kind",
    async (request) => {
      const { onRespond } = renderCard(request);
      onRespond.mockRejectedValueOnce(
        new HttpError(409, "This request is no longer open."),
      );

      await userEvent.click(denial(request));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Could not send the response. This request is no longer open.",
      );

      await userEvent.click(denial(request));
      expect(onRespond).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );

  it.each(requests)(
    "sends one answer to $kind while it is on its way",
    async (request) => {
      const { onRespond } = renderCard(request);
      onRespond.mockReturnValue(new Promise(() => {}));

      await userEvent.dblClick(denial(request));

      expect(onRespond).toHaveBeenCalledOnce();
    },
  );

  it.each(requests)(
    "takes no answer to $kind once it is settled",
    (request) => {
      renderCard(request, "done");

      expect(buttons()).toEqual([]);
    },
  );

  it.each(requests)(
    "says where to answer $kind when Porta cannot do it",
    (request) => {
      renderCard({ ...request, options: [] });

      expect(buttons()).toEqual([]);
      expect(
        screen.getByText("Answer this in the agent's own app."),
      ).toBeInTheDocument();
    },
  );
});
