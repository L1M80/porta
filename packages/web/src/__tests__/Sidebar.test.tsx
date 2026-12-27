import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { chatOutbox, threadOutbox } from "../api/outboxes";
import { threadsApi } from "../api/threads";
import { Sidebar } from "../components/Sidebar";
import type { NativeSession, ThreadSummary } from "../contract";
import type { ConversationEntry } from "../hooks/useConversations";
import { agent, at, human } from "../test/threads";
import {
  describeEntry,
  groupByProject,
  toSidebarEntries,
} from "../transforms/sidebarEntries";
import { LOCAL_ANTIGRAVITY } from "../utils/agents";

const project = { name: "porta", path: "/work/porta" };

const conversation = (id: string, status = "IDLE"): ConversationEntry => ({
  id,
  summary: {
    summary: `Conversation ${id}`,
    stepCount: 4,
    lastModifiedTime: at(1),
    trajectoryId: id,
    status: `CASCADE_RUN_STATUS_${status}`,
    createdTime: at(0),
    workspaces: [{ workspaceFolderAbsoluteUri: "file:///work/porta" }],
  },
});

const session = (
  nativeSessionId: string,
  more: Partial<NativeSession> = {},
): NativeSession => ({
  environmentId: "local",
  adapterId: "codex",
  nativeSessionId,
  title: `Session ${nativeSessionId}`,
  project,
  updatedAt: at(2),
  activity: "idle",
  ...more,
});

const thread = (
  id: string,
  more: Partial<ThreadSummary> = {},
): ThreadSummary => ({
  id,
  title: `Thread ${id}`,
  project,
  createdAt: at(0),
  updatedAt: at(3),
  participants: [human, agent("codex"), agent("claude")],
  status: "idle",
  sessions: [],
  ...more,
});

const entriesOf = (sources: Partial<Parameters<typeof toSidebarEntries>[0]>) =>
  toSidebarEntries({
    conversations: [],
    threads: [],
    sessions: [],
    nameOf: () => "Codex",
    ...sources,
  });

describe("toSidebarEntries", () => {
  it("lists what continues in a thread once, as the thread", () => {
    const entries = entriesOf({
      conversations: [conversation("c1"), conversation("c2")],
      sessions: [
        session("s1"),
        session("s2"),
        // Another machine, or a thread this client does not know yet.
        session("s1", { environmentId: "env_1", title: "On the laptop" }),
        session("s3", { threadId: "th_new" }),
        // The same as conversation c2.
        session("c2", { adapterId: "antigravity" }),
      ],
      threads: [
        thread("th_1", {
          sessions: [
            session("s1"),
            session("c1", { adapterId: "antigravity" }),
          ],
        }),
      ],
    });
    expect(entries.map(({ title }) => title)).toEqual([
      "Thread th_1",
      "Conversation c2",
      "Session s2",
      "On the laptop",
    ]);
  });

  it("has a name for a chat without a title", () => {
    const untitled = conversation("c1");
    untitled.summary.summary = "";
    expect(entriesOf({ conversations: [untitled] })).toMatchObject([
      { title: "Chat" },
    ]);
  });

  it("leaves the local chats with Antigravity to their own list", () => {
    // Deleted a moment ago, or from another app than the chosen one.
    const chat = session("c1", { adapterId: "antigravity" });
    const elsewhere = { environmentId: "env_1", title: "On the laptop" };
    expect(
      entriesOf({ sessions: [chat, { ...chat, ...elsewhere }] }),
    ).toMatchObject([{ kind: "session", title: "On the laptop" }]);
  });

  it("puts what needs an answer first, and chats without a project last", () => {
    const groups = groupByProject(
      entriesOf({
        conversations: [conversation("old", "UNLOADED")],
        threads: [
          thread("th_new", { updatedAt: at(9) }),
          thread("th_running", { status: "running" }),
          thread("th_waiting", { status: "waiting" }),
          thread("th_free", { project: undefined, updatedAt: at(10) }),
          thread("th_web", { project: { name: "website" }, updatedAt: at(8) }),
        ],
      }),
    );
    expect(groups.map(({ project }) => project)).toEqual([
      "porta",
      "website",
      undefined,
    ]);
    expect(groups[0].entries.map(({ id }) => id)).toEqual([
      "th_waiting",
      "th_running",
      "th_new",
      "old",
    ]);
  });

  it("puts a thread that nobody can read last", () => {
    const unreadable = {
      project: undefined,
      updatedAt: "",
      participants: [],
      damaged: "It is damaged at line 4.",
    };
    const [group] = groupByProject(
      entriesOf({
        threads: [
          thread("th_bad", unreadable),
          thread("th_1", { project: undefined }),
          thread("th_2", { project: undefined, updatedAt: at(9) }),
        ],
      }),
    );
    expect(group.entries.map(({ id }) => id)).toEqual([
      "th_2",
      "th_1",
      "th_bad",
    ]);
  });

  describe("a thread that was made from a chat", () => {
    const antigravity = (id: string, nativeSessionId: string) =>
      agent(id, {
        agent: { ...LOCAL_ANTIGRAVITY, nativeSessionId, access: "ask" },
      });
    const first = antigravity("first", "c1");
    const second = antigravity("second", "c2");
    const made = thread("th_1", {
      project: { name: "website-next" },
      participants: [human, first, second],
    });
    const chat = conversation("c1");
    const other = conversation("c2");
    const placeOf = (
      { id }: ThreadSummary,
      sources: Parameters<typeof entriesOf>[0],
    ) => entriesOf(sources).find((entry) => entry.id === id)?.project;

    it("stands where the chat was, as long as that is in the list", () => {
      const summary = { ...chat.summary, projectName: "Website" };
      const conversations = [other, { ...chat, summary }];
      expect(placeOf(made, { conversations, threads: [made] })).toBe("Website");

      const participants = [human, { ...first, leftAt: at(5) }, second];
      const left = { ...made, participants };
      expect(placeOf(left, { conversations, threads: [left] })).toBe("Website");

      expect(placeOf(made, { conversations: [other], threads: [made] })).toBe(
        "website-next",
      );
    });

    it("keeps its own project while nobody knows that of the chat", () => {
      const summary = { ...chat.summary, workspaces: [] };
      const conversations = [{ ...chat, summary }];
      expect(placeOf(made, { conversations, threads: [made] })).toBe(
        "website-next",
      );
    });
  });
});

describe("describeEntry", () => {
  beforeEach(() => void vi.setSystemTime(new Date(at(10))));
  afterEach(() => void vi.useRealTimers());

  const describeAll = (...sources: Parameters<typeof entriesOf>) =>
    entriesOf(...sources).map((entry) => describeEntry(entry));

  it("says when, and who, whatever kind it is", () => {
    const gone = agent("gemini", { leftAt: at(2) });
    expect(
      describeAll({
        conversations: [conversation("c1")],
        sessions: [session("s1")],
        threads: [
          thread("th_1", {
            participants: [human, agent("codex"), gone, agent("claude")],
          }),
        ],
      }),
    ).toEqual([
      "7m ago · codex, claude",
      "9m ago · Antigravity",
      "8m ago · Codex",
    ]);
  });

  it("says in place of the time what goes on right now", () => {
    expect(
      describeAll({
        conversations: [conversation("c1", "RUNNING")],
        sessions: [session("s1", { activity: "running" })],
        threads: [
          thread("th_1", { status: "running" }),
          thread("th_2", { status: "waiting" }),
        ],
      }),
    ).toEqual([
      "Working… · codex, claude",
      "Needs your answer · codex, claude",
      "Working… · Antigravity",
      "Working… · Codex",
    ]);
  });

  it("names the project only where it is asked to", () => {
    const [entry] = entriesOf({ sessions: [session("s1")] });
    expect(describeEntry(entry, "porta")).toBe("8m ago · Codex · porta");
  });
});

describe("Sidebar", () => {
  beforeEach(() => localStorage.clear());

  const show = (
    entries: ReturnType<typeof toSidebarEntries>,
    activeId: string | null = null,
    problem?: string,
  ) => {
    const props = {
      entries,
      onOpen: vi.fn(),
      onNew: vi.fn(),
      onSearch: vi.fn(),
      onDelete: vi.fn(),
      onSettings: vi.fn(),
      onToggle: vi.fn(),
      problem,
      missing: [],
      loading: false,
      isOpen: true,
    };
    const { rerender } = render(<Sidebar {...props} activeId={activeId} />);
    return {
      ...props,
      update: (
        entries: ReturnType<typeof toSidebarEntries>,
        activeId: string | null,
      ) =>
        rerender(<Sidebar {...props} entries={entries} activeId={activeId} />),
    };
  };
  const row = (title: string) =>
    screen.getByText(title).closest<HTMLElement>(".sidebar-row")!;
  const buttonsOf = (title: string) =>
    within(row(title)).getAllByRole("button");

  it("offers to delete chats and threads, but not the sessions of an agent", async () => {
    const entries = entriesOf({
      conversations: [conversation("c1")],
      threads: [thread("th_1")],
      sessions: [session("s1")],
    });
    const { onDelete, onOpen } = show(entries);
    expect(buttonsOf("Session s1")).toHaveLength(1);

    for (const title of ["Thread th_1", "Conversation c1"]) {
      const [text, menu] = buttonsOf(title);
      expect(text).toHaveTextContent(title);
      expect(menu).toHaveAccessibleName("More options");
      await userEvent.click(menu);
      await userEvent.click(screen.getByRole("button", { name: "Delete" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(onDelete.mock.calls.map(([{ id }]) => id)).toEqual(["th_1", "c1"]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("opens an entry of any kind", async () => {
    const entries = entriesOf({
      conversations: [conversation("c1")],
      threads: [thread("th_1")],
      sessions: [session("s1")],
    });
    const { onOpen } = show(entries, "c1");
    expect(buttonsOf("Conversation c1")[0]).toHaveAttribute(
      "aria-current",
      "page",
    );
    for (const { title } of entries) {
      await userEvent.click(buttonsOf(title)[0]);
    }
    expect(onOpen.mock.calls).toEqual(entries.map((entry) => [entry]));
  });

  it("says where a message was not sent, as long as nobody has seen to it", async () => {
    vi.spyOn(api, "sendMessage").mockRejectedValue(new Error("No quota"));
    vi.spyOn(threadsApi, "post").mockRejectedValue(new Error("offline"));
    const message = { clientMessageId: "m1", text: "Go" };
    show(
      entriesOf({
        conversations: [conversation("c1"), conversation("c2")],
        threads: [thread("th_1")],
      }),
    );
    const unsent = () =>
      [...document.querySelectorAll(".sidebar-row")]
        .filter((entry) => entry.textContent?.includes("Not sent · "))
        .map((entry) => entry.querySelector(".entry-title")?.textContent);
    expect(unsent()).toEqual([]);
    await act(async () => {
      await chatOutbox.send("c1", { ...message, plannerType: "planning" });
      await threadOutbox.send("th_1", { ...message, to: [] });
    });
    expect(unsent()).toEqual(["Thread th_1", "Conversation c1"]);
    act(() => {
      chatOutbox.discard("c1", "m1");
      threadOutbox.discard("th_1", "m1");
    });
    expect(unsent()).toEqual([]);
  });

  it("says what is wrong above the entries that it has", () => {
    const reason = "Porta cannot be reached.";
    show(entriesOf({ conversations: [conversation("c1")] }), null, reason);
    expect(screen.getByRole("alert")).toHaveTextContent(reason);
    expect(screen.getByText("Conversation c1")).toBeVisible();
  });

  it("says what is wrong with a thread in place of its age", () => {
    show(
      entriesOf({
        threads: [
          thread("th_bad", {
            updatedAt: "",
            participants: [],
            damaged: "It is damaged at line 4.",
          }),
        ],
      }),
    );
    expect(row("Thread th_bad").querySelector(".entry-line")).toHaveTextContent(
      /^It is damaged at line 4\.$/,
    );
    // Somebody may still want to repair it.
    expect(buttonsOf("Thread th_bad")).toHaveLength(1);
  });

  it("opens and shuts a project, and says which one it is", async () => {
    show(
      entriesOf({
        threads: [1, 2, 3, 4].map((n) =>
          thread(`th_${n}`, { project: undefined, updatedAt: at(9 - n) }),
        ),
        sessions: [session("s1")],
      }),
    );
    const header = screen.getByRole("button", { name: /^No project/ });
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText("Thread th_4")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show all (4)" }));
    expect(screen.getByText("Thread th_4")).toBeVisible();

    await userEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Thread th_1")).toBeNull();
    expect(screen.getByText("Session s1")).toBeVisible();
  });

  it("marks what has changed since it was open", () => {
    const at3 = entriesOf({ threads: [thread("th_1"), thread("th_2")] });
    const { update } = show(at3, "th_1");
    const changed = entriesOf({
      threads: [
        thread("th_1", { updatedAt: at(5) }),
        thread("th_2", { updatedAt: at(5) }),
      ],
    });
    const dot = (title: string) => row(title).querySelector(".item-dot");

    update(changed, "th_1");
    expect(dot("Thread th_1")).toBeNull();
    update(changed, null);
    expect(dot("Thread th_1")).toBeNull();

    update(
      entriesOf({
        threads: [thread("th_1", { updatedAt: at(6) }), thread("th_2")],
      }),
      null,
    );
    expect(dot("Thread th_1")).not.toBeNull();
    // Never opened: everything in it is new anyway.
    expect(dot("Thread th_2")).toBeNull();
  });
});
