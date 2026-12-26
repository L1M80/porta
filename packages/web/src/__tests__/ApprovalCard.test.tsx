import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { HttpError } from "../api/client";
import { ApprovalCard } from "../components/ApprovalCard";
import type {
  ApprovalOption,
  ApprovalQuestion,
  ApprovalRequest,
} from "../contract";

const deny: ApprovalOption = { id: "deny", intent: "deny", label: "Deny" };
const allow: ApprovalOption = { id: "allow", intent: "allow", label: "Allow" };

const fileRequest: ApprovalRequest = {
  id: "file-1",
  kind: "file_access",
  title: "Allow write access to this path:",
  subject: "file:///work/porta/src/App.tsx",
  detail: "outside workspace",
  options: [
    deny,
    { id: "once", intent: "allow", label: "Allow Once" },
    { id: "conversation", intent: "allow", label: "Allow This Conversation" },
  ],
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
  options: [deny, allow],
};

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

function renderCard(request: ApprovalRequest, waiting = true) {
  const onRespond = vi.fn().mockResolvedValue(undefined);
  const { container } = render(
    <ApprovalCard request={request} waiting={waiting} onRespond={onRespond} />,
  );
  return { onRespond, card: container.firstElementChild! };
}

const button = (name: string) => screen.getByRole("button", { name });
const textField = () =>
  screen.queryByRole("textbox", { name: "Custom answer" });

describe("ApprovalCard for permissions", () => {
  it("shows what is asked, for what, where and why", () => {
    renderCard({ ...commandRequest, detail: "Needs network access" });

    expect(screen.getByText("Run this command?")).toBeInTheDocument();
    expect(screen.getByText("git push")).toBeInTheDocument();
    expect(screen.getByText("/work/porta")).toBeInTheDocument();
    expect(screen.getByText("Needs network access")).toBeInTheDocument();
  });

  it.each([
    [fileRequest, "Deny", "deny"],
    [fileRequest, "Allow Once", "once"],
    [fileRequest, "Allow This Conversation", "conversation"],
    [toolRequest, "Deny", "deny"],
    [toolRequest, "Allow", "allow"],
    [commandRequest, "Allow", "allow"],
    [changeRequest, "Deny", "deny"],
  ])("answers $kind with the option %s", async (request, label, optionId) => {
    const { onRespond } = renderCard(request);

    await userEvent.click(button(label));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({ optionId });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("keeps the server's order and marks the last option that allows", () => {
    renderCard(fileRequest);

    expect(
      screen.getAllByRole("button").map(({ className }) => className),
    ).toEqual([
      "approve-btn file-permission-btn deny",
      "approve-btn file-permission-btn allow-once",
      "approve-btn file-permission-btn allow-conversation",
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
    const { card } = renderCard({ ...changeRequest, detail });

    expect(card.querySelector("pre")?.textContent).toBe(detail);
  });

  it("shows that access to a file was answered, also once the agent goes on", async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const { container, rerender } = render(
      <ApprovalCard request={fileRequest} waiting onRespond={onRespond} />,
    );
    expect(container.firstElementChild).toHaveClass("cmd-wait");

    await userEvent.click(button("Allow Once"));
    rerender(
      <ApprovalCard
        request={{ ...fileRequest, options: [] }}
        waiting={false}
        onRespond={onRespond}
      />,
    );

    expect(container.firstElementChild).toHaveClass("cmd-ok");
  });

  it("offers buttons again for the next request on the same card", async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <ApprovalCard request={toolRequest} waiting onRespond={onRespond} />,
    );
    await userEvent.click(button("Allow"));

    const next = { ...toolRequest, id: "tool-2", subject: "example.org" };
    rerender(<ApprovalCard request={next} waiting onRespond={onRespond} />);
    await userEvent.click(button("Deny"));

    expect(onRespond).toHaveBeenLastCalledWith({ optionId: "deny" });
  });
});

describe("ApprovalCard for questions", () => {
  it("sends the chosen option", async () => {
    const { onRespond, card } = renderCard(questionRequest(question()));
    expect(card).toHaveClass("cmd-wait");

    await userEvent.click(screen.getByText("Alpha"));
    await userEvent.click(screen.getByText("Beta"));
    await userEvent.click(button("Submit"));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      answers: [{ questionId: "0", optionIds: ["b"] }],
    });
    expect(card).toHaveClass("cmd-ok");
    expect(screen.queryByText("Submit")).not.toBeInTheDocument();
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
  });

  it("explains options and shows the answer that was given", () => {
    renderCard(
      {
        ...questionRequest(
          question({
            options: [
              { id: "a", label: "Alpha", description: "The first one" },
            ],
          }),
        ),
        detail: "Answered: Alpha",
        options: [],
      },
      false,
    );

    expect(screen.getByText("The first one")).toBeInTheDocument();
    expect(screen.getByText("Answered: Alpha")).toBeInTheDocument();
  });
});

describe("ApprovalCard for every kind", () => {
  const requests = [...permissionRequests, questionRequest(question())];
  const denial = ({ kind }: ApprovalRequest) =>
    button(kind === "question" ? "Skip" : "Deny");

  it.each(requests)(
    "lets the reader try again after a failed answer to $kind",
    async (request) => {
      const { onRespond, card } = renderCard(request);
      onRespond.mockRejectedValueOnce(
        new HttpError(409, "This request is no longer open."),
      );

      await userEvent.click(denial(request));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Could not send your answer. This request is no longer open.",
      );
      expect(card).toHaveClass("cmd-wait");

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
      const { card } = renderCard(request, false);

      for (const control of screen.queryAllByRole("button")) {
        expect(control).toBeDisabled();
      }
      expect(card).not.toHaveClass("cmd-wait");
    },
  );

  it.each(requests)("offers nothing for $kind without options", (request) => {
    renderCard({ ...request, options: [] });

    for (const control of screen.queryAllByRole("button")) {
      expect(control).toBeDisabled();
    }
  });
});
