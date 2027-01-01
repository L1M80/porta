import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { TaskBoard } from "../components/thread/TaskBoard";
import type { AccessLevel, Run, ThreadSnapshot, WorkTask } from "../contract";
import { choose, list, offered } from "../test/select";
import {
  ACCESS_LEVELS,
  agent,
  at,
  environment,
  human,
  message,
  run,
  snapshot,
} from "../test/threads";
import { fromSnapshot } from "../transforms/threadState";

vi.mock("../api/threads");

const save = vi.mocked(threadsApi.task);
const start = vi.mocked(threadsApi.startTask);
const onRun = vi.fn();
let environments: ReturnType<typeof environment>[];

const task = (id: string, more: Partial<WorkTask> = {}): WorkTask => ({
  id,
  revision: 1,
  title: `Title of ${id}`,
  done: false,
  dependsOn: [],
  paths: [],
  ...more,
});

/** Nobody can tell whether the agent still works. */
const LOST: Partial<Run> = {
  status: "interrupted",
  error: { code: "connection_lost", message: "The connection broke." },
};

/** codex is the Driver of the thread. Both agents may do the same. */
const threadWith = (access: AccessLevel) => ({
  ...snapshot().thread,
  participants: [
    human,
    ...["codex", "claude"].map((id) =>
      agent(id, {
        agent: {
          environmentId: "local",
          adapterId: id,
          access,
          driver: id === "codex",
        },
      }),
    ),
  ],
});

/** Knows which task is open, and also opens T2 from outside of the board. */
function Panel(thread: Partial<ThreadSnapshot>) {
  const [selectedId, select] = useState<string>();
  return (
    <>
      <button type="button" onClick={() => select("T2")}>
        Elsewhere
      </button>
      <TaskBoard
        environments={environments}
        state={fromSnapshot(snapshot(thread))}
        selectedId={selectedId}
        onSelect={select}
        onRun={onRun}
      />
    </>
  );
}

/** Shows the board of a thread. The result shows what has changed there. */
function show(thread: Partial<ThreadSnapshot>) {
  const { rerender } = render(<Panel {...thread} />);
  return (changed: Partial<ThreadSnapshot>) =>
    rerender(<Panel {...thread} {...changed} />);
}

/** An answer that only comes when the test wants it to. */
function pending<T>() {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (answer = resolve));
  return { promise, answer: (value: T) => act(async () => answer(value)) };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => userEvent.click(button(name));
/** The button that opens a task, wherever it stands. */
const link = (id: string) => button(new RegExp(`^${id}(?!\\d)`));
const open = (id: string) => userEvent.click(link(id));
const related = (name: string) => screen.getByRole("list", { name });
const heading = () => screen.getByRole("heading", { level: 3 });
const alert = () => screen.getByRole("alert");
const noAlert = () => expect(screen.queryByRole("alert")).toBeNull();
const checkboxes = () =>
  screen
    .getAllByRole("checkbox")
    .map((box) => box.closest("label")!.textContent);
const field = (name: string) => screen.getByRole("textbox", { name });
const fill = async (name: string, text: string) => {
  await userEvent.clear(field(name));
  await userEvent.type(field(name), text);
};

beforeEach(() => {
  vi.resetAllMocks();
  save.mockResolvedValue({});
  start.mockResolvedValue({ message: message("m2", 6) });
  environments = [environment()];
});

describe("the board", () => {
  it("shows the current reviewer, rework and subtask dependency of an agent plan", async () => {
    const entry = {
      goalMessageId: "g",
      driverId: "codex",
      reviewerId: "claude",
    };
    const first = task("T1", entry);
    const second = task("T2", { ...entry, parentId: first.id, reviewOf: "m1" });
    const refresh = show({
      thread: threadWith("auto"),
      tasks: [first, second],
      runs: [run("r1", { taskId: "T2", role: "driver", status: "completed" })],
    });
    expect(link("T1")).toHaveTextContent("Blocked");
    expect(link("T2")).toHaveTextContent("To review");
    expect(within(link("T2")).getByLabelText("Reviewer: claude")).toBeVisible();
    refresh({
      tasks: [first, { ...second, reviewOf: undefined }],
      runs: [
        run("r2", {
          participantId: "claude",
          taskId: "T2",
          role: "reviewer",
          automatic: true,
          status: "completed",
        }),
      ],
    });
    expect(link("T2")).toHaveTextContent("Rework");
    expect(within(link("T2")).getByLabelText("Driver: codex")).toBeVisible();
    await open("T1");
    for (const label of ["Start", "Review", "Mark done"])
      expect(button(label)).toBeDisabled();
  });

  it("shows the goal, how much is done, and what belongs together", () => {
    const discussion = {
      id: "d1",
      status: "active" as const,
      startedAt: at(0),
      turnsUsed: 0,
      tokensUsed: 0,
      waiting: [],
      goal: "Read fast",
    };
    show({
      thread: { ...snapshot().thread, discussion },
      tasks: [
        task("T1"),
        task("T2", { parentId: "T1", done: true }),
        task("T3", { parentId: "T1" }),
        task("T4", { dependsOn: ["T1"] }),
      ],
    });
    expect(screen.getByRole("heading")).toHaveTextContent("Read fast");
    const progress = screen.getByRole("progressbar", { name: "1 of 4 done" });
    expect(progress).toHaveAttribute("value", "1");
    expect(progress).toHaveAttribute("max", "4");

    expect(within(link("T1")).getByRole("img")).toHaveAccessibleName(
      "1 of 2 subtasks done",
    );
    const parts = within(link("T1").closest("li")!).getByRole("list");
    expect(within(parts).getAllByRole("button")).toEqual([
      link("T2"),
      link("T3"),
    ]);
  });

  it.each([
    ["Goal", undefined],
    ["Auto goal", { runId: "r1", agentId: "codex", requestId: "m1" }],
  ])("says above the goal who has set it: %s", (label, auto) => {
    const discussion = {
      id: "d1",
      status: "active" as const,
      startedAt: at(0),
      turnsUsed: 0,
      tokensUsed: 0,
      waiting: [],
      goal: "Read fast",
      goalState: { team: ["codex", "claude"], checking: false, auto },
    };
    show({ thread: { ...snapshot().thread, discussion } });
    expect(screen.getByRole("heading")).toHaveTextContent("Read fast");
    expect(screen.getByText(label)).toBeVisible();
  });

  it("has the title of a thread without a goal, and starts empty", () => {
    show({ tasks: [] });
    expect(screen.getByRole("heading")).toHaveTextContent("Cache");
    expect(screen.getByText("No tasks yet.")).toBeVisible();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(button("New task")).not.toHaveFocus();
  });

  it.each<[string, Partial<WorkTask>, Partial<Run>?]>([
    ["Open", {}],
    ["Ready", { driverId: "codex" }],
    ["Blocked", { driverId: "codex", dependsOn: ["T1"] }],
    ["Queued", {}, { status: "queued" }],
    ["In progress", {}, { status: "running", role: "driver" }],
    ["In review", {}, { status: "running", role: "reviewer" }],
    ["Needs your answer", {}, { status: "waiting" }],
    ["To review", {}, { status: "completed", role: "driver" }],
    ["Reviewed", {}, { status: "completed", role: "reviewer" }],
    ["Stopped", {}, { status: "canceled" }],
    ["Failed", {}, { status: "failed" }],
    ["Done", { done: true }, { status: "completed" }],
  ])("says that a task is: %s", (label, more, last) => {
    show({
      tasks: [task("T1"), task("T2", more)],
      runs: last ? [run("r1", { taskId: "T2", ...last })] : [],
    });
    expect(within(link("T2")).getByText(label)).toBeVisible();
  });

  it("goes by the run at work, or else by one that nobody knows the end of", () => {
    const [lost, working, behind] = [
      LOST,
      { status: "running" as const },
      { status: "queued" as const },
    ].map((more, index) =>
      run(`r${index}`, { taskId: "T1", createdAt: at(index), ...more }),
    );
    const update = show({
      tasks: [task("T1")],
      runs: [behind, working, lost],
    });
    expect(within(link("T1")).getByText("In progress")).toBeVisible();
    update({ runs: [lost, { ...working, status: "completed" }] });
    expect(within(link("T1")).getByText("Unconfirmed")).toBeVisible();
  });

  it("draws the dependencies, and leaves out what only belongs together", async () => {
    show({
      tasks: [
        task("T1", { done: true }),
        task("T2", { dependsOn: ["T1"] }),
        task("T3", { dependsOn: ["T1", "T2"] }),
        task("T4", { parentId: "T1" }),
      ],
    });
    await click("Graph");
    expect(button("Graph")).toHaveAttribute("aria-pressed", "true");
    expect(button("Graph")).toHaveFocus();
    const links = () =>
      [...document.querySelectorAll<SVGPathElement>("svg > .task-link")].map(
        ({ dataset: { from, to, look } }) => `${from} ${to} ${look}`,
      );
    expect(links()).toEqual(["T1 T2 done", "T1 T3 done", "T2 T3 open"]);
    await userEvent.hover(link("T2"));
    expect(links()).toEqual(["T1 T3 done", "T1 T2 near", "T2 T3 near"]);
    expect(link("T3").title).toBe("Title of T3\nDepends on T1 and T2");
    const others = heading().parentElement!;
    expect(others).toHaveTextContent(/^No dependencies/);
    expect(within(others).getAllByRole("button")).toEqual([link("T4")]);

    await open("T3");
    await click("All tasks");
    expect(button("Graph")).toHaveAttribute("aria-pressed", "true");
    expect(link("T3")).toHaveFocus();
  });
});

describe("a task", () => {
  it("leads to all others that it has to do with, and back", async () => {
    show({
      tasks: [
        task("T1", { done: true }),
        task("T2", {
          description: "Two\nlines",
          dependsOn: ["T1"],
          paths: ["src/cache"],
        }),
        task("T3", { parentId: "T2" }),
        task("T4", { dependsOn: ["T2"] }),
      ],
    });
    await open("T2");
    expect(heading()).toHaveTextContent("T2 Open Title of T2");
    expect(heading()).toHaveFocus();
    expect(screen.getByText(/^Two\s+lines$/)).toBeVisible();
    expect(screen.getByText("src/cache")).toBeVisible();
    expect(related("Depends on")).toHaveTextContent(/^T1/);
    expect(related("Needed by")).toHaveTextContent(/^T4/);
    expect(related("Subtasks")).toHaveTextContent(/^T3/);

    await open("T3");
    expect(related("Part of")).toHaveTextContent(/^T2/);
    await click("All tasks");
    expect(link("T3")).toHaveFocus();
  });

  it("waits for its dependencies to start, and for its subtasks to be done", async () => {
    const first = task("T1");
    const others = [
      task("T2", {
        driverId: "codex",
        reviewerId: "claude",
        dependsOn: ["T1"],
      }),
      task("T3", { parentId: "T2" }),
    ];
    const update = show({ tasks: [first, ...others] });
    await open("T2");
    expect(screen.getByText("Waiting for T1 and T3.")).toBeVisible();
    for (const name of ["Start", "Review", "Mark done"])
      expect(button(name)).toBeDisabled();

    update({ tasks: [{ ...first, done: true }, ...others] });
    expect(screen.getByText("Waiting for T3.")).toBeVisible();
    expect(button("Start")).toBeEnabled();
    expect(button("Review")).toBeEnabled();
    expect(button("Mark done")).toBeDisabled();
  });

  it("is done and open again as the human wants, unless the server objects", async () => {
    const update = show({ tasks: [task("T1", { revision: 3 })] });
    await open("T1");
    await click("Mark done");
    expect(save).toHaveBeenLastCalledWith("th_1", {
      action: "finish",
      id: "T1",
      revision: 3,
    });
    update({ tasks: [task("T1", { revision: 4, done: true })] });
    save.mockRejectedValue(new Error("T2 is done and depends on T1."));
    await click("Reopen");
    expect(save).toHaveBeenLastCalledWith("th_1", {
      action: "reopen",
      id: "T1",
      revision: 4,
    });
    expect(alert()).toHaveTextContent("T2 is done and depends on T1.");
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("stays done for as long as others that are done rely on it", async () => {
    const tasks = [
      task("T1", { done: true }),
      task("T2", { done: true, dependsOn: ["T1"] }),
    ];
    const update = show({ tasks });
    await open("T1");
    expect(button("Reopen")).toBeDisabled();
    expect(button("Reopen")).toHaveAttribute("title", "Used by T2");
    update({ tasks: [tasks[0], { ...tasks[1], done: false }] });
    expect(button("Reopen")).toBeEnabled();
    expect(button("Reopen")).not.toHaveAttribute("title");
  });

  it("goes only after a question, and not while others refer to it", async () => {
    const update = show({
      tasks: [task("T1"), task("T2", { dependsOn: ["T1"] })],
    });
    await open("T1");
    expect(button("Delete")).toBeDisabled();
    expect(button("Delete")).toHaveAttribute("title", "Used by T2");

    await open("T2");
    await click("Delete");
    const question = screen.getByRole("dialog", { name: "Delete T2?" });
    expect(save).not.toHaveBeenCalled();
    save.mockImplementation(async () => {
      update({ tasks: [task("T1")] });
      return {};
    });
    await userEvent.click(within(question).getByText("Delete"));
    expect(save).toHaveBeenCalledExactlyOnceWith("th_1", {
      action: "remove",
      id: "T2",
      revision: 1,
    });
    expect(button("New task")).toHaveFocus();
  });

  it.each<[string, Partial<Run>]>([
    ["queued", { status: "queued" }],
    ["at work", { status: "running" }],
    ["waiting", { status: "waiting" }],
    ["lost", LOST],
  ])("stays as it is while its run is %s, and leads there", async (_, more) => {
    const last = run("r2", { taskId: "T1", role: "driver", ...more });
    const update = show({
      tasks: [task("T1", { driverId: "codex", reviewerId: "claude" })],
      runs: [last],
    });
    await open("T1");
    for (const name of ["Start", "Review", "Mark done", "Edit", "Delete"])
      expect(screen.queryByRole("button", { name })).toBeNull();
    await click(/^codex/);
    expect(onRun).toHaveBeenCalledExactlyOnceWith("r2");

    update({ runs: [{ ...last, status: "completed", error: undefined }] });
    for (const name of ["Start", "Review", "Mark done", "Edit", "Delete"])
      expect(button(name)).toBeEnabled();
  });
});

describe("the form", () => {
  it("creates a task, for the Driver of the thread unless told otherwise", async () => {
    show({ thread: threadWith("edit"), tasks: [] });
    await click("New task");
    expect(field("Title")).toHaveFocus();
    expect(button("Create")).toBeDisabled();
    await fill("Title", " Cache reads ");
    await fill("Files", "src/cache.ts\n\n  test/cache \n");
    await choose("Reviewer", "claude");
    await click("Create");
    expect(save).toHaveBeenCalledExactlyOnceWith("th_1", {
      action: "create",
      clientTaskId: expect.any(String),
      fields: {
        title: "Cache reads",
        driverId: "codex",
        reviewerId: "claude",
        dependsOn: [],
        paths: ["src/cache.ts", "test/cache"],
      },
    });
    expect(start).not.toHaveBeenCalled();
    expect(button("New task")).toHaveFocus();
  });

  it("swaps a goal task's roles when its Reviewer is picked as Driver", async () => {
    show({
      thread: threadWith("auto"),
      tasks: [
        task("T1", {
          goalMessageId: "m1",
          driverId: "codex",
          reviewerId: "claude",
        }),
      ],
    });
    await open("T1");
    await click("Edit");
    await choose("Driver", "claude");
    expect(list("Driver")).toHaveTextContent("claude");
    expect(list("Reviewer")).toHaveTextContent("codex");
    await click("Save");
    expect(save).toHaveBeenCalledExactlyOnceWith("th_1", {
      action: "edit",
      id: "T1",
      revision: 1,
      fields: {
        title: "Title of T1",
        driverId: "claude",
        reviewerId: "codex",
        dependsOn: [],
        paths: [],
      },
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("adds a subtask that cannot wait for what it is part of", async () => {
    show({ tasks: [task("T1"), task("T2", { parentId: "T1" }), task("T3")] });
    await open("T1");
    await click("Add subtask");
    expect(list("Parent")).toHaveTextContent("T1 Title of T1");
    expect(checkboxes()).toEqual(["T2 Title of T2", "T3 Title of T3"]);
    await userEvent.click(screen.getByRole("checkbox", { name: /^T3/ }));
    await fill("Title", "Measure");
    await click("Create");
    expect(save).toHaveBeenCalledExactlyOnceWith("th_1", {
      action: "create",
      clientTaskId: expect.any(String),
      fields: {
        title: "Measure",
        parentId: "T1",
        dependsOn: ["T3"],
        paths: [],
      },
    });
    expect(heading()).toHaveTextContent("Title of T1");
  });

  it("saves the version that was opened, and can clear each field", async () => {
    show({
      tasks: [
        task("T1"),
        task("T2", {
          revision: 5,
          description: "Old",
          driverId: "codex",
          dependsOn: ["T1"],
          parentId: "T1",
          paths: ["src"],
        }),
      ],
    });
    await open("T2");
    await click("Edit");
    await fill("Title", "Cache");
    await userEvent.clear(field("Description"));
    await userEvent.clear(field("Files"));
    await choose("Driver", "None");
    await choose("Parent", "None");
    await userEvent.click(screen.getByRole("checkbox", { name: /^T1/ }));
    await click("Save");
    expect(save).toHaveBeenCalledExactlyOnceWith("th_1", {
      action: "edit",
      id: "T2",
      revision: 5,
      fields: { title: "Cache", dependsOn: [], paths: [] },
    });
  });

  it("offers nothing that would wait for itself", async () => {
    show({
      tasks: [
        task("T1"),
        task("T2", { dependsOn: ["T1"] }),
        task("T3", { parentId: "T1" }),
        task("T4", { dependsOn: ["T3"] }),
        task("T5"),
      ],
    });
    await open("T1");
    await click("Edit");
    expect(checkboxes()).toEqual([
      "T3 Title of T3",
      "T4 Title of T4",
      "T5 Title of T5",
    ]);
    await userEvent.click(list("Parent"));
    expect(offered()).toEqual([
      "None",
      "T2 Title of T2",
      "T4 Title of T4",
      "T5 Title of T5",
    ]);
  });

  it("offers each agent for one role, and nobody who has left", async () => {
    const { thread } = snapshot();
    const left = agent("gemini", { leftAt: at(3) });
    show({
      thread: { ...thread, participants: [...thread.participants, left] },
      tasks: [task("T1", { driverId: "codex", reviewerId: "gemini" })],
    });
    await open("T1");
    expect(screen.getByText("has left")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    await click("Edit");
    await userEvent.click(list("Reviewer"));
    expect(offered()).toEqual(["None", "codex@codex", "claude@claude"]);
    expect(screen.getByRole("option", { name: /codex/ })).toBeDisabled();
    await userEvent.click(list("Reviewer"));
    await click("Save");
    expect(save).toHaveBeenCalledExactlyOnceWith("th_1", {
      action: "edit",
      id: "T1",
      revision: 1,
      fields: {
        title: "Title of T1",
        driverId: "codex",
        dependsOn: [],
        paths: [],
      },
    });
  });

  it("keeps what was typed after a failure, and saves nothing twice", async () => {
    show({ tasks: [] });
    await click("New task");
    save.mockRejectedValueOnce(new Error("Too many tasks."));
    await fill("Title", "Cache{Enter}");
    expect(alert()).toHaveTextContent("Too many tasks.");
    expect(field("Title")).toHaveValue("Cache");

    const { promise, answer } = pending<object>();
    save.mockReturnValueOnce(promise);
    await click("Create");
    noAlert();
    expect(button("Create")).toBeDisabled();
    await userEvent.type(field("Title"), "{Enter}");
    expect(save).toHaveBeenCalledTimes(2);
    await answer({});
    expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("stays open when another task is selected elsewhere", async () => {
    show({ tasks: [task("T1"), task("T2")] });
    await open("T1");
    await click("Edit");
    await fill("Title", "Cache");
    await click("Elsewhere");
    expect(field("Title")).toHaveValue("Cache");
    await click("Cancel");
    expect(heading()).toHaveTextContent("Title of T2");
  });
});

describe("a task that somebody else changes", () => {
  const seen = task("T1", { title: "Cache", description: "Old" });
  const newer = { ...seen, revision: 2, description: "New", paths: ["src"] };

  /** Opens the form and changes the title. */
  async function edit() {
    const update = show({ tasks: [seen] });
    await open("T1");
    await click("Edit");
    await fill("Title", "Cache reads");
    return update;
  }

  it("is not saved before the human has seen it, and keeps both changes", async () => {
    const update = await edit();
    update({ tasks: [newer] });
    expect(alert()).toHaveTextContent(
      "T1 has changed since you opened it: Description and Files.",
    );
    expect(button("Save")).toBeDisabled();
    expect(field("Title")).toHaveValue("Cache reads");
    expect(field("Description")).toHaveValue("Old");

    await click("Keep mine");
    noAlert();
    expect(field("Description")).toHaveValue("New");
    expect(save).not.toHaveBeenCalled();
    await click("Save");
    expect(save).toHaveBeenCalledExactlyOnceWith("th_1", {
      action: "edit",
      id: "T1",
      revision: 2,
      fields: {
        title: "Cache reads",
        description: "New",
        dependsOn: [],
        paths: ["src"],
      },
    });
  });

  it("can replace what the human has typed", async () => {
    const update = await edit();
    update({ tasks: [newer] });
    await click("Load latest");
    noAlert();
    expect(field("Title")).toHaveValue("Cache");
    expect(field("Description")).toHaveValue("New");
    expect(button("Save")).toBeEnabled();
  });

  it("can be saved after the server was the first to notice", async () => {
    const update = await edit();
    save.mockRejectedValueOnce(new Error("The task has changed."));
    await click("Save");
    expect(alert()).toHaveTextContent("The task has changed.");
    update({ tasks: [newer] });
    expect(alert()).toHaveTextContent("T1 has changed since you opened it");
    await click("Keep mine");
    noAlert();
    await click("Save");
    expect(save.mock.calls.map(([, body]) => body)).toMatchObject([
      { revision: 1 },
      { revision: 2 },
    ]);
  });

  it("waits for a run that has begun, without losing what was typed", async () => {
    const update = await edit();
    const started = { ...seen, revision: 2 };
    const working = run("r1", { taskId: "T1" });
    update({ tasks: [started], runs: [working] });
    expect(alert()).toHaveTextContent("T1 already has a run in progress.");
    expect(button("Save")).toBeDisabled();
    update({ tasks: [started], runs: [{ ...working, status: "completed" }] });
    await click("Keep mine");
    expect(field("Title")).toHaveValue("Cache reads");
    expect(button("Save")).toBeEnabled();
  });
});

describe("the message for an agent", () => {
  const cache = task("T1", {
    revision: 4,
    title: "Cache reads",
    description: "With a test.",
    driverId: "codex",
    reviewerId: "claude",
  });

  async function draft(name = "Start", access: AccessLevel = "full") {
    const update = show({ thread: threadWith(access), tasks: [cache] });
    await open("T1");
    await click(name);
    return update;
  }

  it("shows who gets what with which access, and only goes when it is sent", async () => {
    await draft();
    expect(heading()).toHaveTextContent("Start T1");
    expect(screen.getByText("codex")).toBeVisible();
    expect(screen.getByText("Driver")).toBeVisible();
    expect(screen.getByText("Full access")).toBeVisible();
    expect(field("Message")).toHaveValue("Cache reads\n\nWith a test.");
    expect(button("Send to codex")).toBeEnabled();
    await click("Cancel");
    expect(button("Start")).toBeEnabled();
    expect(start).not.toHaveBeenCalled();
  });

  it("uses the thread's access while the directory is on its way", async () => {
    environments = [];
    const update = await draft();
    expect(screen.getByTitle("Access")).toHaveTextContent("full");
    environments = [environment()];
    update({});
    expect(screen.getByText("Full access")).toBeVisible();
    expect(button("Send to codex")).toBeEnabled();
  });

  it("goes out once, with the version that was shown", async () => {
    const update = await draft();
    const { promise, answer } =
      pending<Awaited<ReturnType<typeof threadsApi.startTask>>>();
    start.mockReturnValue(promise);
    await userEvent.type(field("Message"), " Today.");
    await userEvent.dblClick(button("Send to codex"));
    expect(start).toHaveBeenCalledExactlyOnceWith("th_1", {
      id: "T1",
      revision: 4,
      role: "driver",
      participantId: "codex",
      text: "Cache reads\n\nWith a test. Today.",
      clientMessageId: expect.any(String),
    });
    expect(save).not.toHaveBeenCalled();

    // The thread is faster than the answer. That is no change to warn of.
    const claimed = [{ ...cache, revision: 5 }];
    const queued = run("r1", {
      taskId: "T1",
      role: "driver",
      status: "queued",
    });
    update({ tasks: claimed, runs: [queued] });
    noAlert();
    expect(button("Send to codex")).toBeDisabled();
    await answer({ message: message("m2", 6) });
    expect(button(/^codex.*Starting/)).toBeVisible();
  });

  it("is the same one when it is sent again, but another one with another text", async () => {
    await draft();
    start.mockRejectedValue(new Error("No connection."));
    await click("Send to codex");
    expect(alert()).toHaveTextContent("No connection.");
    expect(field("Message")).toHaveValue("Cache reads\n\nWith a test.");
    await click("Send to codex");
    await userEvent.type(field("Message"), "!");
    await click("Send to codex");
    const [first, second, third] = start.mock.calls.map(([, body]) => body);
    expect(second).toEqual(first);
    expect(third.clientMessageId).not.toBe(first.clientMessageId);
  });

  it("is gone once the thread has it, although the answer got lost", async () => {
    const update = await draft();
    start.mockRejectedValue(new Error("No connection."));
    await click("Send to codex");
    const [[, { clientMessageId }]] = start.mock.calls;
    update({ messages: [message("m2", 6, { clientMessageId })] });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it.each<[AccessLevel, string]>([
    ["full", "Ask first"],
    ["edit", "Ask first"],
    ["auto", "Auto"],
  ])("lets a Reviewer with %s access: %s", async (access, name) => {
    const machine = environment();
    for (const { capabilities } of machine.agents)
      capabilities.accessLevels = [
        ...ACCESS_LEVELS,
        { level: "auto", name: "Approve for me", description: "With a check" },
      ];
    environments = [machine];
    await draft("Review", access);
    expect(screen.getByText(name)).toBeVisible();
    expect(screen.getByText("Reviewer")).toBeVisible();
    await click("Send to claude");
    expect(start.mock.calls[0][1]).toMatchObject({
      role: "reviewer",
      participantId: "claude",
    });
  });

  it("does not go to anybody after a change that the human has not seen", async () => {
    const update = await draft();
    await userEvent.type(field("Message"), " Today.");
    update({ tasks: [{ ...cache, revision: 5, driverId: undefined }] });
    expect(alert()).toHaveTextContent(
      "T1 has changed since you opened it: Driver.",
    );
    expect(button("Send to codex")).toBeDisabled();

    update({
      tasks: [
        { ...cache, revision: 6, driverId: "claude", reviewerId: undefined },
      ],
    });
    await click("Keep mine");
    expect(field("Message")).toHaveValue("Cache reads\n\nWith a test. Today.");
    expect(start).not.toHaveBeenCalled();
    await click("Send to claude");
    expect(start.mock.calls[0][1]).toMatchObject({
      revision: 6,
      participantId: "claude",
    });
  });

  it("says when the machine of the agent is away", async () => {
    environments = [environment({ connected: false })];
    await draft();
    expect(screen.getByText("desktop is not connected.")).toBeVisible();
  });
});
