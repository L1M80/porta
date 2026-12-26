import { StrictMode } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import {
  CONTRACT_VERSION,
  type EnvironmentInfo,
  type ThreadSummary,
} from "../contract";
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

const session = {
  environmentId: "local",
  adapterId: "codex",
  nativeSessionId: "s1",
  title: "Speed up the login",
  project: { name: "porta", path: "/work/porta" },
  updatedAt: thread.updatedAt,
  activity: "idle",
};

const [codex] = environment().agents;
const antigravity = {
  ...codex,
  adapterId: "antigravity",
  name: "Antigravity",
};
const off = (agent: typeof codex, detail: string): typeof codex => ({
  ...agent,
  state: "unavailable",
  detail,
});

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

/** The agents that the server has from now on. */
function offer(...agents: EnvironmentInfo["agents"]) {
  const agentsOff = [{ adapterId: "claude-code", name: "Claude Code" }];
  const environments = [environment({ agents, agentsOff })];
  answers["GET /api/environments"] = [200, { environments }];
}

/** Lets a request wait until the test breaks the line. */
function breakLater(request: string) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let breakLine: () => void;
  answers[request] = new Promise((_, reject) => {
    breakLine = () => reject(new Error("offline"));
  });
  return () => act(async () => breakLine());
}

/** Sends a message as soon as the page lets one. */
async function send(text: string) {
  const input = screen.getByRole("textbox");
  await vi.waitFor(() => expect(input).toBeEnabled());
  await userEvent.type(input, text);
  const button = screen.getByRole("button", { name: "↑" });
  await vi.waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
}

/** Brings the page up to date. */
const comeBack = () => act(() => void window.dispatchEvent(new Event("focus")));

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
  it("works with a server that leaves out Antigravity", async () => {
    window.history.replaceState(null, "", "/");
    answers["GET /api/health"] = [
      200,
      { languageServers: [], contractVersion: CONTRACT_VERSION },
    ];
    for (const path of ["conversations", "models", "workspaces"]) {
      answers[`GET /api/${path}`] = [404, "404 Not Found"];
    }
    answers["GET /api/sessions"] = [
      200,
      { sessions: [session], problems: [], truncated: false },
    ];
    open();
    expect(await screen.findByText("Speed up the login")).toBeVisible();
    const agents = screen.getByRole("combobox", { name: "Agent" });
    await vi.waitFor(() => expect(agents).toHaveValue("local/codex"));
    const input = () => screen.getByRole("textbox", { name: "Message" });
    await vi.waitFor(() => expect(input()).toBeEnabled());
  });

  describe("the start page", () => {
    const sessions = { sessions: [session], problems: [], truncated: false };
    /** Keeps a request waiting until the test calls the function. */
    const answerLater = (request: string) => {
      let answer!: (body: object) => void;
      answers[request] = new Promise((resolve) => {
        answer = (body) => resolve([200, body]);
      });
      return answer;
    };

    beforeEach(() => {
      offer(antigravity);
      answers["GET /api/workspaces"] = [200, { workspaceInfos: [] }];
      answers["GET /api/conversations"] = [200, { trajectorySummaries: {} }];
      answers["POST /api/conversations"] = [200, { cascadeId: "c2" }];
      answers["POST /api/conversations/c2/messages"] = [200, {}];
      window.history.replaceState(null, "", "/");
    });

    it("does not wait for a project, and keeps what was written until then", async () => {
      const answerSessions = answerLater("GET /api/sessions");
      open();
      const input = () => screen.getByRole("textbox");
      await vi.waitFor(() => expect(input()).toBeEnabled());
      await userEvent.type(input(), "Fix the login");
      await userEvent.click(screen.getByRole("button", { name: /New/ }));
      expect(window.location.pathname).toBe("/");

      answerSessions(sessions);
      await vi.waitFor(() => expect(window.location.pathname).toBe("/porta"));
      expect(input()).toHaveValue("Fix the login");
    });

    it("goes on looking after a visit to the settings", async () => {
      const answerSessions = answerLater("GET /api/sessions");
      open();
      const click = async (name: RegExp) =>
        userEvent.click(await screen.findByRole("button", { name }));
      await click(/Settings/);
      expect(window.location.pathname).toBe("/unknown/settings");
      await click(/Back/);
      expect(window.location.pathname).toBe("/");

      answerSessions(sessions);
      await vi.waitFor(() => expect(window.location.pathname).toBe("/porta"));
    });

    it("looks again with a new chat when there was no project", async () => {
      window.history.replaceState(null, "", "/unknown");
      answers["GET /api/sessions"] = [200, sessions];
      open();
      await userEvent.click(screen.getByRole("button", { name: /New/ }));
      await vi.waitFor(() => expect(window.location.pathname).toBe("/porta"));
    });

    it("sends the first message only to the project that it opens", async () => {
      const answerWorkspaces = answerLater("GET /api/workspaces");
      answers["GET /api/sessions"] = [200, sessions];
      open();
      const input = () => screen.getByRole("textbox");
      await vi.waitFor(() => expect(input()).toBeEnabled());
      await userEvent.type(input(), "Fix the login{Enter}");
      const send = () => screen.getByRole("button", { name: "↑" });
      expect(send()).toBeDisabled();
      expect(input()).toHaveValue("Fix the login");

      const workspaceUri = "file:///work/porta";
      answerWorkspaces({ workspaceInfos: [{ workspaceUri }] });
      // The page is drawn twice until then, which is slow on a busy machine.
      await vi.waitFor(() => expect(send()).toBeEnabled(), 5_000);
      await userEvent.click(send());
      await vi.waitFor(() =>
        expect(window.location.pathname).toBe("/porta/c2"),
      );
      const [, creation] = vi
        .mocked(fetch)
        .mock.calls.find(([, options]) => options?.method === "POST")!;
      expect(JSON.parse(creation!.body as string)).toMatchObject({
        workspaceFolderAbsoluteUri: workspaceUri,
      });
    });

    it("sends without a project when there is none", async () => {
      answerLater("GET /api/sessions");
      open();
      await send("Fix the login");
      await vi.waitFor(() =>
        expect(window.location.pathname).toBe("/unknown/c2"),
      );
    });

    it("opens no project once the human reads something else", async () => {
      const answerSessions = answerLater("GET /api/sessions");
      const elsewhere = { ...conversation, workspaces: [] };
      answers["GET /api/conversations"] = [
        200,
        { trajectorySummaries: { c1: elsewhere } },
      ];
      open();
      await userEvent.click(await screen.findByText(conversation.summary));
      expect(window.location.pathname).toBe("/unknown/c1");

      answerSessions(sessions);
      await screen.findByText(session.title);
      expect(window.location.pathname).toBe("/unknown/c1");
    });
  });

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

  it("offers no choice of agents when there is only Antigravity", async () => {
    offer(antigravity);
    window.history.replaceState(null, "", "/porta");
    open();
    await screen.findByText(conversation.summary);
    await vi.waitFor(() => expect(requests).toContain("GET /api/environments"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("combobox", { name: "Agent" })).toBeNull();
    expect(screen.getByText("Start a conversation")).toBeVisible();
  });

  describe("when an agent cannot be asked", () => {
    beforeEach(() => {
      answers["GET /api/health"] = [
        200,
        { languageServers: [], contractVersion: CONTRACT_VERSION },
      ];
      window.history.replaceState(null, "", "/porta");
    });

    it("says why, and how to switch on the others", async () => {
      offer(off(antigravity, "Antigravity is not running."));
      open();
      const reason = await screen.findByText("Antigravity is not running.");
      expect(within(reason).getByText(/PORTA_AGENTS=/)).toBeVisible();
      expect(screen.getByTitle("Disconnected")).toBeVisible();
    });

    it("says why the only one does not work", async () => {
      offer(off(codex, "Sign in first."));
      open();
      expect(await screen.findByText("Sign in first.")).toBeVisible();
      expect(screen.getByRole("combobox", { name: "Agent" })).toHaveValue(
        "local/codex",
      );
      expect(screen.queryByText(/PORTA_AGENTS=/)).toBeNull();
    });

    it("does not miss the conversations of an Antigravity that is off", async () => {
      answers["GET /api/conversations"] = [404, "404 Not Found"];
      offer(codex);
      open();
      await screen.findByRole("combobox", { name: "Agent" });
      expect(screen.queryByRole("alert")).toBeNull();

      cleanup();
      answers["GET /api/conversations"] = [502, { error: "No answer" }];
      offer(antigravity);
      open();
      expect(await screen.findByRole("alert")).toHaveTextContent("No answer");
    });

    it("keeps a message to one that is gone until the human chooses another", async () => {
      offer(antigravity, codex);
      open();
      const agents = () => screen.getByRole("combobox", { name: "Agent" });
      await screen.findByRole("combobox", { name: "Agent" });
      await userEvent.selectOptions(agents(), "codex");
      const input = () => screen.getByRole("textbox");
      await userEvent.type(input(), "Fix the login");

      offer(antigravity);
      comeBack();
      expect(
        await screen.findByText(/^This agent is off on desktop\./),
      ).toBeVisible();
      expect(agents()).toHaveDisplayValue("Choose an agent");
      expect(input()).toBeDisabled();

      await userEvent.selectOptions(agents(), "Antigravity");
      expect(screen.queryByText(/^This agent is off/)).toBeNull();
      expect(input()).toHaveValue("Fix the login");
    });
  });

  it("does not hand a message that is being written to another agent", async () => {
    offer(off(antigravity, "Antigravity is not running."), codex);
    window.history.replaceState(null, "", "/porta");
    open();
    const agents = await screen.findByRole("combobox", { name: "Agent" });
    await vi.waitFor(() => expect(agents).toHaveValue("local/codex"));
    const input = screen.getByRole("textbox", { name: "Message" });
    await userEvent.type(input, "Fix the login");

    // Antigravity starts, and it would be the usual choice.
    offer(antigravity, codex);
    comeBack();
    const ready = () =>
      within(screen.getByRole("combobox", { name: "Agent" })).getByRole(
        "option",
        { name: "Antigravity" },
      );
    await vi.waitFor(() => expect(ready()).toBeEnabled());
    expect(screen.getByRole("combobox", { name: "Agent" })).toHaveValue(
      "local/codex",
    );
    expect(input).toHaveValue("Fix the login");

    await userEvent.clear(input);
    await vi.waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Agent" })).toHaveValue(
        "local/antigravity",
      ),
    );
  });

  it("keeps pictures with their chat, whichever agent gets them", async () => {
    offer(antigravity, codex);
    window.history.replaceState(null, "", "/porta");
    open();
    const agents = () => screen.getByRole("combobox", { name: "Agent" });
    await screen.findByRole("combobox", { name: "Agent" });
    expect(agents()).toHaveValue("local/antigravity");
    pick(image("a"));
    await userEvent.selectOptions(agents(), "codex");
    expect(agents()).toHaveValue("local/codex");
    expect(previews()).toHaveLength(1);

    await userEvent.click(await screen.findByText(conversation.summary));
    expect(window.location.pathname).toBe("/porta/c1");
    expect(previews()).toHaveLength(0);
    pick(image("b"), image("c"));
    await userEvent.click(screen.getByRole("button", { name: /New/ }));
    expect(previews()).toHaveLength(1);
  });

  it.each([
    ["a thread", thread.title, "th_1"],
    ["a session that does not open", session.title, "session/local/codex/s1"],
  ])("keeps a message that fails while %s is open", async (_, title, path) => {
    offer(antigravity, codex);
    threads = [thread];
    answers["GET /api/sessions"] = [
      200,
      { sessions: [session], problems: [], truncated: false },
    ];
    answers["POST /api/threads"] = [503, { error: "Codex does not answer." }];
    const breakLine = breakLater("POST /api/conversations");
    window.history.replaceState(null, "", "/porta");
    open();
    const item = await screen.findByText(title);
    await send("Do not lose me");
    await userEvent.click(item);
    expect(window.location.pathname).toBe(`/porta/${path}`);
    await breakLine();

    const newChat = screen.getByRole("button", { name: /New/ });
    await userEvent.click(newChat);
    expect(screen.getByText("Do not lose me")).toBeVisible();
    expect(screen.getByText("Failed to send: offline")).toBeVisible();

    // It goes with the page on which somebody has seen it.
    await userEvent.click(item);
    await userEvent.click(newChat);
    expect(screen.queryByText("Do not lose me")).toBeNull();
  });

  it("says that a message failed, even if its agent has gone meanwhile", async () => {
    offer(antigravity, codex);
    const breakLine = breakLater("POST /api/conversations");
    window.history.replaceState(null, "", "/porta");
    open();
    await screen.findByRole("combobox", { name: "Agent" });
    await send("Do not lose me");

    offer(off(antigravity, "Antigravity is not running."), codex);
    requests.length = 0;
    comeBack();
    await vi.waitFor(() => expect(requests).toContain("GET /api/environments"));
    await breakLine();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("Do not lose me")).toBeVisible();
    expect(screen.getByText("Failed to send: offline")).toBeVisible();

    // The next message is for the other agent.
    await userEvent.click(screen.getByRole("button", { name: /New/ }));
    expect(screen.getByRole("combobox", { name: "Agent" })).toHaveValue(
      "local/codex",
    );
  });

  it("stays with the chosen agent when a message for another one fails", async () => {
    offer(antigravity, codex);
    const breakLine = breakLater("POST /api/conversations");
    window.history.replaceState(null, "", "/porta");
    open();
    await screen.findByRole("combobox", { name: "Agent" });
    await send("Plan the trip");
    const newChat = screen.getByRole("button", { name: /New/ });
    await userEvent.click(newChat);
    const agents = screen.getByRole("combobox", { name: "Agent" });
    await userEvent.selectOptions(agents, "codex");
    await userEvent.type(screen.getByRole("textbox"), "Fix the login");
    await breakLine();
    await vi.waitFor(() => expect(console.error).toHaveBeenCalled());

    // Only the page for the other agents calls its button so.
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    // The address of the thread is there a moment before its page is.
    await screen.findByRole("button", { name: "Invite" });
    expect(window.location.pathname).toBe("/porta/th_1");
    await userEvent.click(newChat);
    expect(screen.getByText("Plan the trip")).toBeVisible();
    expect(screen.getByText("Failed to send: offline")).toBeVisible();
  });

  describe("after a look at another page", () => {
    /** Codex is the usual choice now, and Antigravity has not answered yet. */
    async function prepare() {
      offer(antigravity, codex);
      const breakLine = breakLater("POST /api/conversations");
      window.history.replaceState(null, "", "/porta");
      open();
      await screen.findByRole("combobox", { name: "Agent" });
      await send("Plan the trip");
      const newChat = () =>
        userEvent.click(screen.getByRole("button", { name: /New/ }));
      await newChat();
      const agents = screen.getByRole("combobox", { name: "Agent" });
      await userEvent.selectOptions(agents, "codex");
      return { breakLine, newChat };
    }
    const lookAtChat = async () =>
      userEvent.click(await screen.findByText(conversation.summary));
    const lookAtSettings = () =>
      userEvent.click(screen.getByRole("button", { name: "Settings" }));

    it.each([
      ["on its way", "a chat", lookAtChat],
      ["on its way", "the settings", lookAtSettings],
      ["lost", "a chat", lookAtChat],
      ["lost", "the settings", lookAtSettings],
    ])(
      "keeps a message for Codex while one for Antigravity is %s and %s was open",
      async (state, _page, look) => {
        const { breakLine, newChat } = await prepare();
        await userEvent.type(screen.getByRole("textbox"), "Fix the login");
        if (state === "lost") await breakLine();
        await look();
        await newChat();
        expect(screen.getByPlaceholderText("Ask codex")).toHaveValue(
          "Fix the login",
        );
        expect(screen.queryByText("Plan the trip")).toBeNull();

        // It is told as soon as there is room for it.
        await newChat();
        await userEvent.clear(screen.getByRole("textbox"));
        await look();
        await newChat();
        expect(screen.getByText("Plan the trip")).toBeVisible();
      },
    );

    it("tells that a message failed while the next one is for the same agent", async () => {
      const { breakLine, newChat } = await prepare();
      const agents = screen.getByRole("combobox", { name: "Agent" });
      await userEvent.selectOptions(agents, "Antigravity");
      await userEvent.type(screen.getByRole("textbox"), "Water the roses");
      await lookAtChat();
      await breakLine();
      await newChat();
      expect(screen.getByText("Failed to send: offline")).toBeVisible();
      expect(screen.getByPlaceholderText("Ask Antigravity")).toHaveValue(
        "Water the roses",
      );
    });

    it("keeps a message for Antigravity below the one that failed", async () => {
      const { breakLine, newChat } = await prepare();
      await lookAtChat();
      await breakLine();
      await newChat();
      expect(screen.getByText("Plan the trip")).toBeVisible();
      await userEvent.type(
        screen.getByPlaceholderText("Ask Antigravity"),
        "Plan it for May",
      );
      await lookAtChat();
      await newChat();
      expect(screen.getByPlaceholderText("Ask Antigravity")).toHaveValue(
        "Plan it for May",
      );
      expect(screen.getByRole("combobox", { name: "Agent" })).toHaveValue(
        "local/antigravity",
      );
    });
  });

  it("says why the threads are not there", async () => {
    const error = "Another Porta server is using this folder.";
    answers["GET /api/threads"] = [503, { error }];
    window.history.replaceState(null, "", "/porta");
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent(error);
  });

  it("says which sessions are not in the list", async () => {
    const problem = { environmentId: "env_1", message: "laptop is off." };
    answers["GET /api/sessions"] = [
      200,
      {
        sessions: [],
        problems: [
          { ...problem, adapterId: "codex" },
          { ...problem, adapterId: "claude-code" },
        ],
        truncated: true,
      },
    ];
    window.history.replaceState(null, "", "/porta");
    open();
    expect(
      await screen.findByText(
        "laptop is off. Older sessions are not in this list, but the search finds them.",
      ),
    ).toBeVisible();
  });
});
