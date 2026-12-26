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

vi.mock("../api/threads");

const thread: ThreadSummary = {
  ...snapshot().thread,
  status: "idle",
  sessions: [],
  snippet: "a needle in a thread",
};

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
      nameOf={({ adapterId }) => adapterId}
      onOpen={onOpen}
      onClose={() => {}}
    />,
  );
  return userEvent.type(screen.getByRole("textbox"), "needle");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SearchModal", () => {
  it("shows each result once, whoever found it", async () => {
    await setUp({
      threads: [thread],
      conversations: ["c1"],
      sessions: {
        sessions: [
          session("codex", "s1", { threadId: thread.id }),
          session("antigravity", "c1"),
          session("antigravity", "c2"),
          session("antigravity", "c2", { environmentId: "env_1" }),
          session("claude-code", "s2", { threadId: "th_2" }),
          session("codex", "s3"),
        ],
      },
    });
    await screen.findByText("Session s3");
    const results = [
      ...document.querySelectorAll<HTMLElement>(".search-result-item"),
    ];
    expect(
      results.map((result) => [
        result.querySelector(".search-result-title")?.textContent,
        result.querySelector(".search-result-meta")?.textContent,
      ]),
    ).toEqual([
      ["Cache", "Thread · porta"],
      ["Chat c1", "2 matches"],
      ["Session c2", "antigravity · website"],
      ["Session c2", "antigravity · website"],
      ["Session s2", "claude-code · website"],
      ["Session s3", "codex · website"],
    ]);

    for (const result of results) await userEvent.click(result);
    expect(onOpen.mock.calls).toMatchObject([
      [{ kind: "thread", id: "th_1" }],
      [{ kind: "conversation", id: "c1" }],
      [{ kind: "conversation", id: "c2" }],
      [{ kind: "session", session: { environmentId: "env_1" } }],
      [{ kind: "thread", id: "th_2" }],
      [{ kind: "session", session: { nativeSessionId: "s3" } }],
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
    await setUp({ conversations: ["c1"] });
    expect(await screen.findByText("Chat c1")).toBeVisible();
    await vi.waitFor(() =>
      expect(document.querySelector(".loading-spinner")).toBeNull(),
    );
    expect(document.querySelector(".list-note")).toBeNull();
  });
});
