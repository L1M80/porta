import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ActivityList } from "../components/thread/ActivityList";
import type {
  CommandItem,
  FileChangeItem,
  ItemStatus,
  RunActivity,
  ThreadApproval,
} from "../contract";
import { approval, at } from "../test/threads";

/** A step that has run a command. Its output is the same with a "!". */
const ran = (name: string, more: Partial<CommandItem> = {}): RunActivity => ({
  id: `step-${name}`,
  runId: "run-1",
  item: {
    kind: "command",
    status: "done",
    command: name,
    output: `${name}!`,
    ...more,
  },
});
const button = (name: string | RegExp) => screen.queryByRole("button", { name });

function renderEdit(status: ItemStatus) {
  const item: FileChangeItem = {
    kind: "file_change",
    status,
    description: "Edited cache.ts",
    path: "/work/porta/src/cache.ts",
  };
  render(
    <ActivityList
      activity={[{ id: "1", runId: "run-1", item }]}
      approvals={[]}
    />,
  );
  expect(screen.getByText("cache.ts")).toBeInTheDocument();
}

describe("ActivityList", () => {
  it.each([
    ["failed", "Failed"],
    ["canceled", "Canceled"],
    ["interrupted", "Interrupted"],
  ] as const)("says that an edit was not made: %s", (status, text) => {
    renderEdit(status);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it.each(["running", "done"] as const)(
    "adds nothing when it is %s",
    (status) => {
      renderEdit(status);
      expect(screen.queryByText(/failed|canceled|interrupted/i)).toBeNull();
    },
  );

  it("keeps what an agent says between its steps apart from its thoughts", () => {
    render(
      <ActivityList
        activity={[
          {
            id: "1",
            runId: "run-1",
            item: {
              kind: "agent_message",
              text: "Now I know **enough**.",
              reasoning: "The store reads the whole file.",
            },
          },
        ]}
        approvals={[]}
      />,
    );

    const thoughts = screen.getByText("Thoughts").closest("details")!;
    expect(thoughts).toHaveTextContent("The store reads the whole file.");
    expect(thoughts.open).toBe(false);
    const said = screen.getByText("enough").parentElement!;
    expect(said).toHaveTextContent(/^Now I know enough\.$/);
    expect(thoughts).not.toContainElement(said);
  });

  describe("commands in a row", () => {
    /** Shows these steps. The returned function shows others. */
    const renderSteps = (...steps: RunActivity[]) => {
      const { rerender } = render(
        <ActivityList activity={steps} approvals={[]} />,
      );
      return (...next: RunActivity[]) =>
        rerender(<ActivityList activity={next} approvals={[]} />);
    };

    it("take one line, and are all there on demand", async () => {
      const user = userEvent.setup();
      renderSteps(ran("one"), ran("two"), ran("three", { cwd: "/work/porta" }));
      const group = button(/^3 commands/)!;
      expect(group).toHaveTextContent("one · two · three");
      expect(document.querySelectorAll(".message")).toHaveLength(1);

      await user.click(group);
      expect(document.querySelectorAll(".message")).toHaveLength(4);
      expect(screen.getByText("/work/porta")).toBeInTheDocument();
      await user.click(button("two")!);
      expect(screen.getByText("two!")).toBeInTheDocument();
      expect(screen.queryByText("one!")).toBeNull();
      await user.click(screen.getAllByRole("button", { name: "Copy" })[1]);
      expect(await navigator.clipboard.readText()).toBe("$ two\ntwo!");

      await user.click(group);
      expect(document.querySelectorAll(".message")).toHaveLength(1);
    });

    it("stand on their own as long as there are few, or when one has failed", () => {
      renderSteps(
        ran("one"),
        ran("two"),
        ran("three", { exitCode: 1 }),
        ran("four"),
        ran("five", { status: "running" }),
      );
      expect(button(/commands/)).toBeNull();
      for (const name of ["one", "two", "three", "four", "five"])
        expect(button(new RegExp(`^${name}`))).toBeInTheDocument();
    });

    it("stay open while others come in, once the reader has opened one", async () => {
      const show = renderSteps(ran("two"), ran("three", { status: "running" }));
      await userEvent.click(button("three")!);
      const output = screen.getByText("three!");

      // Now they fold, but not under the eyes of the reader.
      show(ran("two"), ran("three"), ran("four"));
      expect(button(/^3 commands/)).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByText("three!")).toBe(output);
      show(ran("one"), ran("two"), ran("three"), ran("four"), ran("five"));
      expect(button(/^5 commands/)).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByText("three!")).toBe(output);

      await userEvent.click(button(/^5 commands/)!);
      show(
        ...["one", "two", "three", "four", "five", "six"].map((name) =>
          ran(name),
        ),
      );
      expect(button(/^6 commands/)).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByText("three!")).toBeNull();
    });
  });

  describe("a request", () => {
    it("stands in place of the step that waits for it, and is answered elsewhere", () => {
      const activity = [
        ran("make"),
        ran("make deploy", { status: "waiting", output: undefined }),
      ];
      const { rerender } = render(
        <ActivityList activity={activity} approvals={[approval()]} />,
      );
      expect(button("make")).toBeInTheDocument();
      expect(screen.getAllByText("make deploy")).toHaveLength(1);
      expect(document.querySelector(".info-card-text")).toHaveTextContent(
        "Waiting for you: Run this command? make deploy",
      );
      expect(button("Approve")).toBeNull();

      // Porta has heard of the step, but not yet of the request.
      rerender(<ActivityList activity={activity} approvals={[]} />);
      expect(button("make deploy")).toBeInTheDocument();
    });

    const renderDecision = (decision: Partial<ThreadApproval>) => {
      const approval: ThreadApproval = {
        id: "a1",
        runId: "run-1",
        participantId: "codex",
        status: "allowed",
        requestedAt: at(1),
        request: {
          id: "native-1",
          kind: "command",
          title: "Allow this command:",
          subject: "make deploy",
          options: [],
        },
        ...decision,
      };
      render(<ActivityList activity={[]} approvals={[approval]} />);
      return document.querySelector(".info-card-text")!.textContent;
    };

    it("shows what the human decided", () => {
      const decision = { resolution: "Allow once", resolvedBy: "human" };
      expect(renderDecision(decision)).toBe(
        "You allowed (Allow once): Allow this command: make deploy",
      );
    });

    it("does not put a decision down to them that they did not make", () => {
      expect(renderDecision({ resolution: "Allow once" })).toBe(
        "Reported as allowed (Allow once): Allow this command: make deploy",
      );
    });

    it("shows that nobody answered", () => {
      expect(renderDecision({ status: "expired" })).toBe(
        "Closed without an answer: Allow this command: make deploy",
      );
    });
  });
});
