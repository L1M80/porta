import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "../components/Sidebar";
import type { NativeSession, ThreadSummary } from "../contract";
import type { ConversationEntry } from "../hooks/useConversations";
import { agent, at, human } from "../test/threads";
import { groupByProject, toSidebarEntries } from "../transforms/sidebarEntries";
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
    expect(groups.map(({ name }) => name)).toEqual([
      "porta",
      "website",
      "No Workspace",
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

describe("Sidebar", () => {
  beforeEach(() => localStorage.clear());

  const show = (
    entries: ReturnType<typeof toSidebarEntries>,
    activeId: string | null = null,
    error: string | null = null,
  ) => {
    const props = {
      entries,
      onOpen: vi.fn(),
      onNew: vi.fn(),
      onDelete: vi.fn(),
      onSettings: vi.fn(),
      onToggle: vi.fn(),
      nameOf: () => "Codex",
      missing: [],
      loading: false,
      error,
      connected: true,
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
  const item = (title: string) =>
    screen.getByText(title).closest<HTMLElement>(".sidebar-item")!;

  it("offers to delete threads, but not the sessions of an agent", async () => {
    const entries = entriesOf({
      threads: [thread("th_1", { status: "waiting" })],
      sessions: [session("s1")],
    });
    const { onDelete, onOpen } = show(entries);
    expect(item("Thread th_1")).toHaveTextContent("Needs your answer");
    expect(within(item("Session s1")).queryByRole("button")).toBeNull();

    await userEvent.click(
      within(item("Thread th_1")).getByTitle("More options"),
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onDelete).toHaveBeenCalledWith(entries[0]);

    await userEvent.click(item("Session s1"));
    expect(onOpen.mock.calls).toEqual([[entries[1]]]);
  });

  it("says why it is empty, but keeps what it has when one request fails", () => {
    const reason = "API 401: Porta asks for its access token here.";
    show([], null, reason);
    expect(screen.getByRole("alert")).toHaveTextContent(reason);
    cleanup();

    show(entriesOf({ conversations: [conversation("c1")] }), null, reason);
    expect(screen.getByText("Conversation c1")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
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
    expect(
      item("Thread th_bad").querySelector(".sidebar-item-meta"),
    ).toHaveTextContent(/^It is damaged at line 4\.$/);
    // Somebody may still want to repair it.
    expect(
      within(item("Thread th_bad")).queryByTitle("More options"),
    ).toBeNull();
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
    const dot = (title: string) => item(title).querySelector(".item-dot");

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
