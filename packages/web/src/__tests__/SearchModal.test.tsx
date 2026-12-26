import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { threadsApi } from "../api/threads";
import { SearchModal } from "../components/SearchModal";
import type { ThreadSummary } from "../contract";
import { snapshot } from "../test/threads";

vi.mock("../api/threads");

const thread: ThreadSummary = {
  ...snapshot().thread,
  status: "idle",
  sessions: [],
  snippet: "a needle in a thread",
};

const onOpen = vi.fn();

/** Answers every search, or fails like a server that lacks something. */
function setUp({
  threads,
  conversations,
}: {
  threads?: ThreadSummary[];
  conversations?: string[];
}) {
  const answer =
    <T,>(value: T | undefined) =>
    async (): Promise<T> => {
      if (value) return value;
      throw new Error("Not found");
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
  render(<SearchModal onOpen={onOpen} onClose={() => {}} />);
  return userEvent.type(screen.getByRole("textbox"), "needle");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SearchModal", () => {
  it("shows threads first, then conversations, and opens them", async () => {
    await setUp({ threads: [thread], conversations: ["c1"] });
    await screen.findByText("Chat c1");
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
    ]);

    for (const result of results) await userEvent.click(result);
    expect(onOpen.mock.calls).toEqual([
      [{ kind: "thread", id: "th_1" }],
      [{ kind: "conversation", id: "c1" }],
    ]);
  });

  it("says when there is nothing", async () => {
    await setUp({ threads: [], conversations: [] });
    expect(await screen.findByText('No results for "needle"')).toBeVisible();
  });

  it("does without what an older server lacks", async () => {
    await setUp({ conversations: ["c1"] });
    expect(await screen.findByText("Chat c1")).toBeVisible();
    await vi.waitFor(() =>
      expect(document.querySelector(".loading-spinner")).toBeNull(),
    );
  });
});
