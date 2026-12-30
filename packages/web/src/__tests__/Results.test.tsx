import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import {
  ThreadResults,
  ActivityActions,
  AnswerActions,
  ArtifactList,
} from "../components/thread/Results";
import { fromSnapshot } from "../transforms/threadState";
import { run, snapshot } from "../test/threads";
import { choose } from "../test/select";
import type { Artifact } from "../contract";

vi.mock("../api/threads");

const pin: Artifact = {
  id: "p1",
  kind: "child",
  runId: "r1",
  participantId: "codex",
  itemId: "step",
  agentIndex: 0,
  title: "Report",
};
function renderResults(artifacts: Artifact[] = []) {
  const onQuote = vi.fn();
  const onPinned = vi.fn();
  const onRun = vi.fn();
  const onTask = vi.fn();
  const state = fromSnapshot(
    snapshot({
      artifacts,
      runs: [run("r1")],
      tasks: [
        {
          id: "T1",
          title: "Cache",
          revision: 1,
          paths: [],
          dependsOn: [],
          done: false,
        },
      ],
    }),
  );
  render(
    <ThreadResults state={state} onQuote={onQuote} onPinned={onPinned}>
      <AnswerActions runId="r1" text="Finished." />
      <ActivityActions
        entry={{
          runId: "r1",
          id: "step",
          item: {
            kind: "subagent",
            action: "invoke",
            title: "Worker",
            status: "done",
            agents: [
              {
                role: "Agent",
                typeName: "worker",
                details: [
                  { label: "Instructions", text: "Do not quote" },
                  { label: "Report", text: "Report\n@codex hi" },
                ],
              },
            ],
          },
        }}
      />
      <ActivityActions
        entry={{
          runId: "r1",
          id: "cmd",
          item: { kind: "command", status: "done", command: "Private" },
        }}
      />
      <ArtifactList state={state} onTask={onTask} onRun={onRun} />
    </ThreadResults>,
  );
  return { onQuote, onPinned, onRun, onTask };
}
const click = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

it("quotes only child output, back to its parent or to a chosen participant without sending", async () => {
  const { onQuote } = renderResults();
  await click("Use child result");
  expect(screen.queryByText("Do not quote")).not.toBeInTheDocument();
  await click("Quote");
  expect(onQuote).toHaveBeenCalledWith("codex", "> Report\n> @codex hi");
  await click("Use child result");
  await choose("Quote to", "claude");
  await click("Quote");
  expect(onQuote).toHaveBeenLastCalledWith("claude", "> Report\n> @codex hi");
  expect(threadsApi.post).not.toHaveBeenCalled();
});

it("pins a child by source and promotes a reply with an explicit task title", async () => {
  vi.mocked(threadsApi.pin).mockResolvedValue({ artifact: pin });
  const { onPinned } = renderResults();
  await click("Use child result");
  await choose("Pin to", "T1 · Cache");
  await click("Pin");
  expect(threadsApi.pin).toHaveBeenCalledWith("th_1", {
    runId: "r1",
    itemId: "step",
    agentIndex: 0,
    taskId: "T1",
  });
  await waitFor(() => expect(onPinned).toHaveBeenCalledWith(pin));
  await click("Use answer");
  await choose("Pin to", "New task…");
  await userEvent.type(
    screen.getByRole("textbox", { name: "Task title" }),
    "Verify",
  );
  await click("Create & pin");
  expect(threadsApi.pin).toHaveBeenLastCalledWith("th_1", {
    runId: "r1",
    newTask: "Verify",
  });
  expect(threadsApi.startTask).not.toHaveBeenCalled();
});

it("opens the pinned source only on demand and keeps task/run links", async () => {
  vi.mocked(threadsApi.artifact).mockResolvedValue({ text: "Full report" });
  const { onRun, onTask } = renderResults([{ ...pin, taskId: "T1" }]);
  expect(threadsApi.artifact).not.toHaveBeenCalled();
  await click("View run");
  await click("T1 · Cache");
  expect(onRun).toHaveBeenCalledWith("r1");
  expect(onTask).toHaveBeenCalledWith("T1");
  await click("Report");
  expect(await screen.findByText("Full report")).toBeVisible();
  expect(threadsApi.artifact).toHaveBeenCalledWith("th_1", "p1");
  await click("Close");
  await click("Unpin");
  expect(threadsApi.unpin).toHaveBeenCalledWith("th_1", "p1");
});
