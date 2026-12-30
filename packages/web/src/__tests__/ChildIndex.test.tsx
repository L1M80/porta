import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it, expect, vi } from "vitest";
import type { RunActivity, SubagentEntry } from "../contract";
import { ActivityList } from "../components/thread/ActivityList";

it("joins updates by identity, navigates to the actual report and distinguishes an unconfirmed end", async () => {
  const child = (id: string): SubagentEntry => ({
    id,
    role: "Tester",
    typeName: "worker",
    status: "running",
    details: [],
  });
  const activity: RunActivity[] = [
    {
      id: "a",
      runId: "r",
      item: {
        kind: "subagent",
        action: "invoke",
        title: "Spawn",
        status: "done",
        agents: [child("one"), child("two")],
      },
    },
    {
      id: "b",
      runId: "r",
      item: {
        kind: "subagent",
        action: "manage",
        title: "Collect",
        status: "done",
        agents: [
          {
            ...child("two"),
            status: "done",
            details: [
              { label: "Report", text: "Tests passed", isResult: true },
            ],
          },
        ],
      },
    },
    {
      id: "c",
      runId: "r",
      item: {
        kind: "subagent",
        action: "manage",
        title: "Close",
        status: "done",
        agents: [{ ...child("two"), status: "done" }],
      },
    },
  ];
  const work = (isLive: boolean) => (
    <ActivityList activity={activity} approvals={[]} isLive={isLive} />
  );
  const { rerender } = render(work(true));
  const tree = within(screen.getByRole("list", { name: "Subagents" }));
  expect(tree.getAllByRole("button")).toHaveLength(2);
  expect(tree.getByText("Running")).toBeInTheDocument();
  rerender(work(false));
  expect(tree.getByText("Unconfirmed")).toBeInTheDocument();
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  await userEvent.click(tree.getByRole("button", { name: /Tester.*Done/ }));
  expect(scroll).toHaveBeenCalled();
  expect(document.activeElement).toHaveTextContent("Collect");
  rerender(
    <ActivityList
      activity={[
        ...activity,
        {
          id: "d",
          runId: "r",
          item: {
            kind: "subagent",
            action: "message",
            title: "Follow up",
            status: "done",
            agents: [{ ...child("two"), status: undefined }],
          },
        },
      ]}
      approvals={[]}
      isLive
    />,
  );
  expect(tree.queryByText("Done")).toBeNull();
  await userEvent.click(
    tree.getByRole("button", { name: /Tester.*two.*Unknown/ }),
  );
  expect(document.activeElement).toHaveTextContent("Follow up");
  scroll.mockRestore();
});
