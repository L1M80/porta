import { StrictMode } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { CONTRACT_VERSION, type ThreadSummary } from "../contract";
import { image, pick, previews } from "../test/images";
import { environment, snapshot } from "../test/threads";

const thread: ThreadSummary = {
  ...snapshot().thread,
  status: "idle",
  sessions: [
    { environmentId: "local", adapterId: "antigravity", nativeSessionId: "c1" },
  ],
};

const conversation = {
  summary: "Speed up the start page",
  stepCount: 2,
  lastModifiedTime: thread.updatedAt,
  trajectoryId: "c1",
  status: "CASCADE_RUN_STATUS_IDLE",
  createdTime: thread.createdAt,
  workspaces: [{ workspaceFolderAbsoluteUri: "file:///work/porta" }],
};

/** Porta answers with JSON, except for a path that it does not know. */
type Answer = [status: number, body: object | string];

/** What the server knows. The tests change it. */
let threads: ThreadSummary[];
/** Answers in place of the usual ones, by method and path. */
let answers: Record<string, Answer | Promise<Answer>>;
const requests: string[] = [];

function respond(method: string, path: string): Answer | Promise<Answer> {
  const request = `${method} ${path}`;
  requests.push(request);
  if (answers[request]) return answers[request];
  switch (request) {
    case "GET /api/health":
      return [
        200,
        { languageServers: [{}], contractVersion: CONTRACT_VERSION },
      ];
    case "GET /api/workspaces":
      return [
        200,
        { workspaceInfos: [{ workspaceUri: "file:///work/porta" }] },
      ];
    case "GET /api/models":
      return [200, { clientModelConfigs: [] }];
    case "GET /api/conversations":
      return [200, { trajectorySummaries: { c1: conversation } }];
    case "GET /api/conversations/c1/items":
      return [
        200,
        { contractVersion: CONTRACT_VERSION, offset: 0, items: [], total: 0 },
      ];
    case "GET /api/environments":
      return [200, { environments: [environment()] }];
    case "GET /api/sessions":
      return [200, { sessions: [], problems: [], truncated: false }];
    case "GET /api/threads":
      return [200, { threads }];
    case "POST /api/threads":
      threads = [thread];
      return [200, { thread, created: true }];
    case "GET /api/threads/th_1":
      return [200, { ...snapshot(), contractVersion: CONTRACT_VERSION }];
    case "DELETE /api/threads/th_1":
      return [503, { error: "The disk is full." }];
    default:
      return [404, { error: `Unexpected request: ${method} ${path}` }];
  }
}

const open = () =>
  render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  );

beforeEach(() => {
  localStorage.clear();
  threads = [];
  answers = {};
  requests.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, { method = "GET" }: RequestInit = {}) => {
      const { pathname } = new URL(url, "http://x");
      const [status, body] = await respond(method, pathname);
      if (typeof body === "string") return new Response(body, { status });
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  vi.stubGlobal(
    "WebSocket",
    class {
      close() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("App", () => {
  it("opens the invitation once when a chat becomes a thread", async () => {
    window.history.replaceState(null, "", "/porta/c1");
    open();
    await userEvent.click(
      await screen.findByRole("button", { name: "Invite" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Create thread" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Invite an agent" }),
    ).toBeVisible();
    expect(window.location.pathname).toBe("/porta/th_1");

    // Loads the page again.
    cleanup();
    open();
    await screen.findByRole("textbox", { name: "Message" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("goes on with the model that the chat would use next", async () => {
    const model = (label: string, id: string) => ({
      label,
      modelOrAlias: { model: id },
    });
    answers["GET /api/models"] = [
      200,
      {
        clientModelConfigs: [
          model("Small", "MODEL_SMALL"),
          model("Large", "MODEL_LARGE"),
        ],
      },
    ];
    localStorage.setItem(
      "porta:settings",
      JSON.stringify({ defaultModel: "MODEL_SMALL" }),
    );
    window.history.replaceState(null, "", "/porta/c1");
    open();
    await userEvent.click(await screen.findByText("Small"));
    await userEvent.click(screen.getByRole("button", { name: "Large" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Invite" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Create thread" }),
    );
    await screen.findByRole("dialog", { name: "Invite an agent" });
    const [, creation] = vi
      .mocked(fetch)
      .mock.calls.find(([, options]) => options?.method === "POST")!;
    expect(JSON.parse(creation!.body as string)).toEqual({
      agents: [{ ...thread.sessions[0], model: "Large" }],
    });
  });

  it("shows why a thread was not deleted, and keeps it open", async () => {
    threads = [thread];
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const alert = vi.spyOn(window, "alert").mockReturnValue();
    window.history.replaceState(null, "", "/porta/th_1");
    open();
    const item = (await screen.findByText(thread.title, {
      selector: ".sidebar-item-title",
    }))!.closest<HTMLElement>(".sidebar-item")!;
    await userEvent.click(within(item).getByTitle("More options"));
    await userEvent.click(within(item).getByRole("button", { name: "Delete" }));
    await vi.waitFor(() =>
      expect(alert).toHaveBeenCalledWith(
        "The thread was not deleted. The disk is full.",
      ),
    );
    expect(requests).toContain("DELETE /api/threads/th_1");
    expect(window.location.pathname).toBe("/porta/th_1");
  });

  it("asks to update a server that does not know threads when one is opened", async () => {
    const unknown: Answer = [404, "404 Not Found"];
    answers["GET /api/health"] = [200, { languageServers: [{}] }];
    answers["GET /api/threads"] = unknown;
    answers["GET /api/threads/th_1"] = unknown;
    window.history.replaceState(null, "", "/porta/th_1");
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^Your Porta server is older than this app\. Update the server, then reload this page\.$/,
    );
    expect(await screen.findByText(conversation.summary)).toBeVisible();
  });

  it("shows no threads of a server that speaks another version", async () => {
    threads = [thread];
    answers["GET /api/health"] = [
      200,
      { languageServers: [{}], contractVersion: CONTRACT_VERSION + 1 },
    ];
    window.history.replaceState(null, "", "/porta");
    open();
    await screen.findByText(conversation.summary);
    await vi.waitFor(() => expect(requests).toContain("GET /api/threads"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(thread.title)).toBeNull();
    expect(screen.getByText(conversation.summary)).toBeVisible();
  });

  it("keeps pictures with their chat", async () => {
    window.history.replaceState(null, "", "/porta");
    open();
    pick(image("a"));
    expect(previews()).toHaveLength(1);

    await userEvent.click(await screen.findByText(conversation.summary));
    expect(window.location.pathname).toBe("/porta/c1");
    expect(previews()).toHaveLength(0);
    pick(image("b"), image("c"));
    await userEvent.click(screen.getByRole("button", { name: /New/ }));
    expect(previews()).toHaveLength(1);
  });

  it("keeps a message that fails while a thread is open", async () => {
    threads = [thread];
    vi.spyOn(console, "error").mockImplementation(() => {});
    let breakLine: () => void;
    answers["POST /api/conversations"] = new Promise((_, reject) => {
      breakLine = () => reject(new Error("offline"));
    });
    window.history.replaceState(null, "", "/porta");
    open();
    const item = await screen.findByText(thread.title);
    await userEvent.type(screen.getByRole("textbox"), "Do not lose me{Enter}");
    await userEvent.click(item);
    expect(window.location.pathname).toBe("/porta/th_1");
    await act(async () => breakLine());

    const newChat = screen.getByRole("button", { name: /New/ });
    await userEvent.click(newChat);
    expect(screen.getByText("Do not lose me")).toBeVisible();
    expect(screen.getByText("Failed to send: offline")).toBeVisible();

    // It goes with the page on which somebody has seen it.
    await userEvent.click(item);
    await userEvent.click(newChat);
    expect(screen.queryByText("Do not lose me")).toBeNull();
  });

  it("says why the threads are not there", async () => {
    const error = "Another Porta server is using this folder.";
    answers["GET /api/threads"] = [503, { error }];
    window.history.replaceState(null, "", "/porta");
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent(error);
  });
});
