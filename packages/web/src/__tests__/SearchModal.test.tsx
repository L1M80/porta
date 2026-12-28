import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ContractMismatchError, HttpError } from "../api/client";
import { agentsApi, threadsApi } from "../api/threads";
import { SearchModal } from "../components/SearchModal";
import type {
  NativeSession,
  SessionsResponse,
  ThreadSummary,
} from "../contract";
import { at, snapshot } from "../test/threads";
import { chatEntry, threadEntry } from "../transforms/sidebarEntries";

vi.mock("../api/threads");

const thread: ThreadSummary = {
  ...snapshot().thread,
  updatedAt: at(7),
  status: "idle",
  sessions: [
    { environmentId: "local", adapterId: "codex", nativeSessionId: "s1" },
    { environmentId: "local", adapterId: "antigravity", nativeSessionId: "c1" },
  ],
  snippet: "a needle in a thread",
};

/** What the list has. */
const listed = [
  threadEntry(thread),
  chatEntry("c2", "Fix the login", { project: "porta", status: "running" }),
];

const session = (
  adapterId: string,
  nativeSessionId: string,
  more: Partial<NativeSession> = {},
): NativeSession => ({
  environmentId: "local",
  adapterId,
  nativeSessionId,
  title: `Session ${nativeSessionId}`,
  project: { name: "website" },
  updatedAt: at(1),
  activity: "idle",
  ...more,
});

const onOpen = vi.fn();
const onClose = vi.fn();

/** Whether it matters who takes part. */
let showsAgents = true;

/** Answers every search, or fails like a server that lacks something. */
function setUp(
  {
    threads,
    conversations,
    sessions,
  }: {
    threads?: ThreadSummary[];
    conversations?: string[];
    sessions?: Partial<SessionsResponse>;
  },
  failure: Error = new ContractMismatchError(),
) {
  const answer =
    <T,>(value: T | undefined) =>
    async (): Promise<T> => {
      if (value) return value;
      throw failure;
    };
  vi.mocked(threadsApi.search).mockImplementation(
    answer(threads && { threads }),
  );
  vi.spyOn(api, "search").mockImplementation(
    answer(
      conversations && {
        query: "needle",
        results: conversations.map((id) => ({
          id,
          title: `Chat ${id}`,
          snippets: ["a needle in a chat"],
          matchCount: 2,
        })),
        totalConversations: 9,
        elapsedMs: 1,
      },
    ),
  );
  vi.mocked(agentsApi.sessions).mockImplementation(
    answer(
      sessions && {
        sessions: [],
        problems: [],
        truncated: false,
        ...sessions,
      },
    ),
  );
  render(
    <SearchModal
      entries={listed}
      nameOf={({ adapterId }) => adapterId}
      showsAgents={showsAgents}
      onOpen={onOpen}
      onClose={onClose}
    />,
  );
  return userEvent.type(
    screen.getByRole("textbox", { name: "Search" }),
    "needle",
  );
}

const allAnswered = () =>
  vi.waitFor(() =>
    expect(document.querySelector(".loading-spinner")).toBeNull(),
  );

/** Title, places in the text and last line of each result. */
const results = () =>
  [...document.querySelectorAll(".search-result-item")].map((result) =>
    ["title", "snippets", "meta"].map(
      (part) => result.querySelector(`.search-result-${part}`)?.textContent,
    ),
  );

beforeEach(() => {
  vi.clearAllMocks();
  showsAgents = true;
});

describe("SearchModal", () => {
  it("shows each result once, and as the list does if that has it", async () => {
    await setUp({
      threads: [thread],
      conversations: ["c1", "c2", "c3"],
      sessions: {
        sessions: [
          session("codex", "s1", { threadId: thread.id }),
          session("antigravity", "c2"),
          session("antigravity", "c3"),
          session("antigravity", "c2", { environmentId: "env_1" }),
          session("codex", "s2", { project: undefined }),
        ],
      },
    });
    await screen.findByText("Session s2");
    expect(results()).toEqual([
      ["Cache", "a needle in a thread", "codex, claude · porta"],
      [
        "Fix the login",
        "a needle in a chat",
        "2 matches · Antigravity · porta",
      ],
      // Nobody has told the project of this one, or whether it has one.
      ["Chat c3", "a needle in a chat", "2 matches · Antigravity"],
      ["Session c2", "", "antigravity · website"],
      ["Session s2", "", "codex · No Workspace"],
    ]);

    for (const [title] of results()) {
      await userEvent.click(screen.getByText(title!));
    }
    expect(onOpen.mock.calls).toMatchObject([
      [{ kind: "thread", id: "th_1" }],
      [{ kind: "conversation", id: "c2" }],
      [{ kind: "conversation", id: "c3" }],
      [{ kind: "session", session: { environmentId: "env_1" } }],
      [{ kind: "session", session: { nativeSessionId: "s2" } }],
    ]);
    expect(onClose).toHaveBeenCalledTimes(5);
  });

  it("opens the thread in which a chat or a session goes on", async () => {
    await setUp({
      conversations: ["c1"],
      sessions: { sessions: [session("codex", "s1")] },
    });
    await allAnswered();
    expect(results()).toEqual([
      ["Cache", "a needle in a chat", "2 matches · codex, claude · porta"],
    ]);
    await userEvent.click(screen.getByText("Cache"));
    expect(onOpen).toHaveBeenCalledWith(listed[0]);
  });

  it("says no more than how often it is there while nobody else takes part", async () => {
    showsAgents = false;
    await setUp({ conversations: ["c2", "c3"] });
    await allAnswered();
    expect(results()).toEqual([
      ["Fix the login", "a needle in a chat", "2 matches"],
      ["Chat c3", "a needle in a chat", "2 matches"],
    ]);
  });

  it("says what it could not search", async () => {
    const message = "laptop is not connected.";
    await setUp({
      threads: [],
      conversations: [],
      sessions: {
        problems: ["codex", "claude-code"].map((adapterId) => ({
          environmentId: "env_1",
          adapterId,
          message,
        })),
        truncated: true,
      },
    });
    expect(await screen.findByText('No results for "needle"')).toBeVisible();
    expect(
      screen.getByText(`${message} Older sessions can be missing here.`),
    ).toBeVisible();
  });

  it("says once why several places could not be searched", async () => {
    const message = "Antigravity is not running.";
    const problem = { environmentId: "local", adapterId: "antigravity" };
    await setUp(
      { threads: [thread], sessions: { problems: [{ ...problem, message }] } },
      new HttpError(500, message),
    );
    expect(await screen.findByText("Cache")).toBeVisible();
    expect(await screen.findByText(message)).toBeVisible();
  });

  it("says when Porta cannot be reached", async () => {
    await setUp({}, new TypeError("Failed to fetch"));
    expect(await screen.findByText("Porta cannot be reached.")).toBeVisible();
  });

  it("does without what an older server lacks", async () => {
    await setUp({ conversations: ["c3"] });
    expect(await screen.findByText("Chat c3")).toBeVisible();
    await allAnswered();
    expect(document.querySelector(".list-note")).toBeNull();
  });
});
