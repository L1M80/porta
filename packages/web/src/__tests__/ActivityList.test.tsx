import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ActivityList } from "../components/thread/ActivityList";
import type { FileChangeItem, ItemStatus, ThreadApproval } from "../contract";
import { at } from "../test/threads";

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

  describe("a request", () => {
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
