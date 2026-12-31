import { StrictMode } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { useAgentDirectory } from "../hooks/useAgentDirectory";
import { chatOutbox, NEW_CHAT, newChatOutbox } from "../api/outboxes";
import {
  CONTRACT_VERSION,
  type EnvironmentInfo,
  type ThreadSummary,
} from "../contract";
import { image, pick, previews } from "../test/images";
import { choose, list } from "../test/select";
import { environment, snapshot } from "../test/threads";

vi.mock("../api/presence");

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
  const environments = [environment({ agents })];
  answers["GET /api/environments"] = [200, { environments }];
}

/** Lets a request wait until the test breaks the line. */
function breakLater(request: string) {
  let breakLine: () => void;
  answers[request] = new Promise((_, reject) => {
    breakLine = () => reject(new Error("offline"));
  });
  return () => act(async () => breakLine());
}

/** Keeps a request waiting until the test calls the function. */
function answerLater(request: string) {
  let answer!: (body: object) => void;
  answers[request] = new Promise((resolve) => {
    answer = (body) => resolve([200, body]);
  });
  return (body: object) => act(async () => answer(body));
}

/** Sends a message as soon as the page lets one. */
async function send(text: string) {
  const input = screen.getByRole("textbox");
  await vi.waitFor(() => expect(input).toBeEnabled());
  await userEvent.type(input, text);
  await vi.waitFor(() => expect(sendButton()).toBeEnabled());
  await userEvent.click(sendButton());
}
const sendButton = () => screen.getByRole("button", { name: "Send" });
/** The body of the first message. */
const sent = () => {
  const [, creation] = vi
    .mocked(fetch)
    .mock.calls.find(([, options]) => options?.method === "POST")!;
  return JSON.parse(creation!.body as string);
};

const click = async (name: string) =>
  userEvent.click(await screen.findByRole("button", { name }));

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
  newChatOutbox.clear(NEW_CHAT);
  chatOutbox.clear("c2");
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
  Reflect.deleteProperty(navigator, "serviceWorker");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("App", () => {
  describe("folder projects", () => {
    const projects = ["old", "work"].map((id) => ({
      id,
      name: "porta",
      path: "/" + id + "/porta",
      uri: "file:///" + id + "/porta",
    }));
    beforeEach(() => {
      window.history.replaceState(null, "", "/porta?folder=old");
      offer(antigravity, codex);
      answers["GET /api/threads"] = [200, { threads: [], projects }];
    });

    it("keeps the thread refresh callback stable while updating the sidebar", async () => {
      const { result } = renderHook(() => useAgentDirectory(true, []));
      await vi.waitFor(() => expect(result.current.refreshing).toBe(false));
      const finish = answerLater("GET /api/threads");
      const { refresh } = result.current;
      await act(async () => refresh());
      expect(result.current.refreshing).toBe(true);
      expect(result.current.refresh).toBe(refresh);
      await finish({ threads: [], projects: [] });
      expect(result.current.refreshing).toBe(false);
      expect(result.current.refresh).toBe(refresh);
    });

    it("starts in the selected copy even when the workspace has the same name", async () => {
      open();
      await click("Settings");
      await click("Back to chat");
      expect(window.location.search).toBe("?folder=old");
      await vi.waitFor(() => expect(list("Agent")).toHaveTextContent("codex"));
      await send("Check this copy");
      expect(sent()).toMatchObject({
        project: { name: "porta", path: "/old/porta" },
        agents: [{ adapterId: "codex", cwd: "/old/porta" }],
      });
    });

    it("passes the folder URI to Antigravity instead of leaving it to pick a workspace", async () => {
      offer(antigravity);
      answers["POST /api/conversations"] = [200, { cascadeId: "c2" }];
      answers["POST /api/conversations/c2/messages"] = [200, {}];
      open();
      await screen.findByRole("button", { name: "Add project" });
      await send("Use this folder");
      expect(sent()).toMatchObject({
        workspaceFolderAbsoluteUri: projects[0].uri,
      });
    });

    it("does not fall back to a workspace after a project was removed", async () => {
      answers["GET /api/threads"] = [
        200,
        { threads: [], projects: projects.slice(1) },
      ];
      open();
      await screen.findByText(/This project was removed/);
      await userEvent.type(
        screen.getByRole("textbox", { name: "Message" }),
        "Stay here",
      );
      expect(sendButton()).toBeDisabled();
      await choose("Workspace", "porta");
      expect(window.location.search).toBe("?folder=work");
      await vi.waitFor(() => expect(sendButton()).toBeEnabled());
    });

    it("asks before moving an unsent draft to another folder", async () => {
      open();
      await screen.findByRole("button", { name: "Add project" });
      const message = screen.getByRole("textbox", { name: "Message" });
      await userEvent.type(message, "Still writing");
      await click("New chat in /work/porta");
      await click("Cancel");
      expect(window.location.search).toBe("?folder=old");
      expect(message).toHaveValue("Still writing");
      await click("New chat in /work/porta");
      await click("Move draft");
      expect(window.location.search).toBe("?folder=work");
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
        "Still writing",
      );
    });

    it("keeps a moved draft in its destination without requiring another edit", async () => {
      window.history.replaceState(null, "", "/porta?folder=work");
      open();
      await screen.findByRole("button", { name: "Add project" });
      await userEvent.type(
        screen.getByRole("textbox", { name: "Message" }),
        "Check the old copy",
      );
      await click("New chat in /old/porta");
      await click("Move draft");
      expect(window.location.search).toBe("?folder=old");
      // This conversation is in /work/porta. Do not send the draft there.
      await userEvent.click(await screen.findByText(conversation.summary));
      await vi.waitFor(() =>
        expect(window.location.pathname).toBe("/porta/c1"),
      );
      await click("New Chat");
      expect(window.location.search).toBe("?folder=old");
      await vi.waitFor(() => expect(sendButton()).toBeEnabled());
      await userEvent.click(sendButton());
      expect(sent()).toMatchObject({
        project: { path: "/old/porta" },
        agents: [{ cwd: "/old/porta" }],
        message: { text: "Check the old copy" },
      });
    });

    it("can start with a saved folder even without any workspace or history", async () => {
      window.history.replaceState(null, "", "/");
      answers["GET /api/workspaces"] = [200, { workspaceInfos: [] }];
      answers["GET /api/conversations"] = [200, { trajectorySummaries: {} }];
      open();
      await vi.waitFor(() =>
        expect(window.location.search).toBe("?folder=old"),
      );
      expect(window.location.pathname).toBe("/porta");
    });
  });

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
    await vi.waitFor(() => expect(list("Agent")).toHaveTextContent("codex"));
    const input = () => screen.getByRole("textbox", { name: "Message" });
    await vi.waitFor(() => expect(input()).toBeEnabled());
  });

  describe("the start page", () => {
    const sessions = { sessions: [session], problems: [], truncated: false };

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

      await answerSessions(sessions);
      await vi.waitFor(() => expect(window.location.pathname).toBe("/porta"));
      expect(input()).toHaveValue("Fix the login");
    });

    it("stays without a project where there is none", async () => {
      window.history.replaceState(null, "", "/unknown/c1");
      answers["GET /api/workspaces"] = [
        200,
        { workspaceInfos: [{ workspaceUri: "file:///work/porta" }] },
      ];
      open();
      const click = async (name: RegExp) =>
        userEvent.click(await screen.findByRole("button", { name }));
      await click(/New/);
      expect(window.location.pathname).toBe("/unknown");
      await click(/Settings/);
      expect(window.location.pathname).toBe("/unknown/settings");
      await click(/Back/);
      expect(window.location.pathname).toBe("/unknown");
      await vi.waitFor(() => expect(requests).toContain("GET /api/workspaces"));
      expect(window.location.pathname).toBe("/unknown");
    });

    it("sends the first message only to the project that it opens", async () => {
      const answerWorkspaces = answerLater("GET /api/workspaces");
      answers["GET /api/sessions"] = [200, sessions];
      open();
      const input = () => screen.getByRole("textbox");
      await vi.waitFor(() => expect(input()).toBeEnabled());
      await userEvent.type(input(), "Fix the login{Enter}");
      expect(sendButton()).toBeDisabled();
      expect(input()).toHaveValue("Fix the login");

      const workspaceUri = "file:///work/porta";
      await answerWorkspaces({ workspaceInfos: [{ workspaceUri }] });
      // The page is drawn twice until then, which is slow on a busy machine.
      await vi.waitFor(() => expect(sendButton()).toBeEnabled(), 5_000);
      await userEvent.click(sendButton());
      await vi.waitFor(() =>
        expect(window.location.pathname).toBe("/porta/c2"),
      );
      expect(sent()).toMatchObject({
        workspaceFolderAbsoluteUri: workspaceUri,
      });
    });

    it.each([
      ["Porta does not answer", ["workspaces", "threads", "sessions"]],
      ["one question has no answer", ["workspaces"]],
    ])("goes on looking while %s", async (_, paths) => {
      const lost = paths.map((path) => `GET /api/${path}`);
      for (const request of lost) answers[request] = [530, "No answer"];
      open();
      await vi.waitFor(() => expect(requests).toContain("GET /api/sessions"));
      await act(async () => {});
      expect(window.location.pathname).toBe("/");

      for (const request of lost) delete answers[request];
      await vi.waitFor(
        () => expect(window.location.pathname).toBe("/porta"),
        5_000,
      );
    });

    it("stops looking when Antigravity is left out and the others know none", async () => {
      answers["GET /api/workspaces"] = [404, "404 Not Found"];
      open();
      await vi.waitFor(() => expect(window.location.pathname).toBe("/unknown"));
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

      await answerSessions(sessions);
      expect(window.location.pathname).toBe("/unknown/c1");
    });
  });

  describe("a click on a notification", () => {
    const serviceWorker = new EventTarget();
    const clickNotification = () => {
      const url = `${window.location.origin}/porta/th_1`;
      const data = { type: "open", url };
      const message = new MessageEvent("message", { data });
      act(() => void serviceWorker.dispatchEvent(message));
      expect(window.location.pathname).toBe("/porta/th_1");
    };

    beforeEach(() => {
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: serviceWorker,
      });
      threads = [thread];
      window.history.replaceState(null, "", "/porta");
    });

    it("opens its page without losing what was written", async () => {
      open();
      const input = () => screen.getByRole("textbox");
      await vi.waitFor(() => expect(input()).toBeEnabled());
      await userEvent.type(input(), "Fix the login");

      clickNotification();
      await screen.findByRole("button", { name: "Invite" });
      await userEvent.click(screen.getByRole("button", { name: /New/ }));
      expect(input()).toHaveValue("Fix the login");
    });

    it("shuts the list on a phone, also when its page is open already", async () => {
      vi.stubGlobal("innerWidth", 390);
      open();
      const isListOpen = () => !!document.querySelector(".sidebar-backdrop");
      for (let count = 0; count < 2; count++) {
        await click("Open menu");
        expect(isListOpen()).toBe(true);
        clickNotification();
        expect(isListOpen()).toBe(false);
      }
    });

    it("leaves the list open where there is room for both", async () => {
      open();
      clickNotification();
      expect(document.querySelector(".sidebar-backdrop")).not.toBeNull();
    });

    it("closes the search, and the question before deleting", async () => {
      open();
      await click("Search");
      clickNotification();
      expect(screen.queryByRole("dialog")).toBeNull();

      await click("Participants and settings");
      await click("Delete thread");
      screen.getByRole("dialog", { name: "Delete “Cache”?" });
      clickNotification();
      expect(screen.queryByRole("dialog", { name: /^Delete/ })).toBeNull();
    });
  });

  describe("what somebody writes for a new chat", () => {
    const newChat = async () =>
      userEvent.click(await screen.findByRole("button", { name: /New/ }));
    const input = () => screen.getByRole("textbox", { name: "Message" });
    const agents = () => screen.findByRole("combobox", { name: "Agent" });
    /** An iPhone does that when the human taps on a notification. */
    const loadAnew = (path: string) => {
      cleanup();
      window.history.replaceState(null, "", path);
      open();
    };

    beforeEach(() => {
      offer(antigravity, codex);
      const paths = ["work/porta", "work/website", "old/website"];
      const workspaceInfos = paths.map((path) => ({
        workspaceUri: `file:///${path}`,
      }));
      answers["GET /api/workspaces"] = [200, { workspaceInfos }];
      window.history.replaceState(null, "", "/porta");
    });

    it.each<[string, () => unknown]>([
      ["words", () => userEvent.type(input(), "Fix the login")],
      ["a picture", () => pick(image("a"))],
    ])("stays with its agent, also if it is only %s", async (_, write) => {
      open();
      await agents();
      await choose("Agent", "codex");
      await write();
      await userEvent.click(await screen.findByText(conversation.summary));
      expect(window.location.pathname).toBe("/porta/c1");
      await newChat();
      expect(window.location.pathname).toBe("/porta");
      expect(await agents()).toHaveTextContent("codex");
    });

    it.each([
      ["a notification has opened its page", "/porta/th_1"],
      ["Porta has started again", "/porta"],
    ])("is still there when %s", async (_, path) => {
      open();
      await agents();
      await userEvent.type(input(), "Fix the login");
      loadAnew(path);
      await newChat();
      expect(input()).toHaveValue("Fix the login");
      await vi.waitFor(() => expect(sendButton()).toBeEnabled());
    });

    it.each([true, false])(
      "offers the earlier server's access choices (%s)",
      async (accessLevels) => {
        const agent = {
          ...codex,
          capabilities: { ...codex.capabilities, accessLevels },
        };
        answers["GET /api/environments"] = [
          200,
          { environments: [{ ...environment(), agents: [agent] }] },
        ];
        open();
        await agents();
        expect(list("Access")).toHaveTextContent(
          accessLevels ? "Ask first" : "As set in codex",
        );
        if (accessLevels) await choose("Access", "Edit files");
        else expect(list("Access")).toBeDisabled();
      },
    );

    it.each(["desktop", "phone", "picture"])(
      "keeps the %s draft's access across navigation without authorizing a restored draft",
      async (kind) => {
        const width = kind === "desktop" ? 1024 : 390;
        vi.stubGlobal("innerWidth", width);
        const capabilities = {
          ...codex.capabilities,
          accessLevels: [
            ...codex.capabilities.accessLevels,
            { level: "auto" as const, name: "Auto", description: "" },
          ],
        };
        offer({ ...codex, capabilities });
        open();
        await agents();
        expect(list("Access")).toHaveTextContent(
          width === 390 ? "Auto" : "Ask first",
        );
        if (kind === "picture") await pick(image("a"));
        else await userEvent.type(input(), "A draft");
        vi.stubGlobal("innerWidth", 390);
        act(() => void window.dispatchEvent(new Event("resize")));
        await click("Settings");
        await click("Back to chat");
        expect(list("Access")).toHaveTextContent(
          width === 390 ? "Auto" : "Ask first",
        );
        if (kind === "picture") return;
        loadAnew("/porta");
        await agents();
        expect(input()).toHaveValue("A draft");
        expect(list("Access")).toHaveTextContent("Ask first");
        await click("Send");
        expect(sent().agents[0].access).toBe("ask");
      },
    );

    it("keeps the selected agent when the default changes before typing", async () => {
      vi.stubGlobal("innerWidth", 390);
      offer(codex);
      open();
      await agents();
      await choose("Agent", "codex");
      offer(antigravity, codex);
      comeBack();
      await userEvent.click(list("Agent"));
      await screen.findByRole("option", { name: "Antigravity" });
      expect(list("Agent")).toHaveTextContent("codex");
    });

    it("reloads the draft with its agent and folder, not Full access", async () => {
      open();
      await agents();
      await choose("Agent", "codex");
      await choose("Workspace", "website/old/website");
      await choose("Access", "Full access");
      await click("Confirm");
      await userEvent.type(input(), "Check this copy");
      loadAnew("/website");
      expect(await agents()).toHaveTextContent("codex");
      expect(input()).toHaveValue("Check this copy");
      expect(screen.getByText("/old/website")).toBeVisible();
      expect(list("Access")).toHaveTextContent("Ask first");
    });

    it.each([true, false])(
      "does not carry Full access back from Settings (started: %s)",
      async (started) => {
        offer(codex);
        const finish = answerLater("POST /api/threads");
        open();
        await agents();
        await choose("Access", "Full access");
        await click("Confirm");
        await send("Use it once");
        expect(sent().agents[0].access).toBe("full");
        await click("Settings");
        if (started) await finish({ thread, created: true });
        await click("Back to chat");
        expect(input()).toHaveValue("");
        expect(list("Access")).toHaveTextContent("Ask first");
        if (!started) await finish({ thread, created: true });
        await send("Another chat");
        const bodies = vi
          .mocked(fetch)
          .mock.calls.filter(([, options]) => options?.method === "POST")
          .map(([, options]) => JSON.parse(options!.body as string));
        expect(bodies.map(({ agents }) => agents[0].access)).toEqual([
          "full",
          "ask",
        ]);
      },
    );

    it("goes along to another project, and back", async () => {
      open();
      await agents();
      await userEvent.type(input(), "Fix the login");
      await choose("Workspace", "website/old/website");
      expect(window.location.pathname).toBe("/website");
      expect(screen.getByText("/old/website")).toBeVisible();
      expect(input()).toHaveValue("Fix the login");

      await act(async () => {
        const isBack = new Promise((resolve) =>
          window.addEventListener("popstate", resolve, { once: true }),
        );
        window.history.back();
        await isBack;
      });
      expect(window.location.pathname).toBe("/porta");
      expect(list("Workspace")).toHaveTextContent("porta");
      expect(input()).toHaveValue("Fix the login");
    });

    it("shows on the page of its project when it was not sent", async () => {
      answers["POST /api/conversations"] = [503, { error: "Not now." }];
      open();
      await agents();
      await send("Fix the login");
      await screen.findByText("Failed to send: Not now.");
      window.history.replaceState(null, "", "/website");
      loadAnew("/website");
      await agents();
      expect(screen.queryByText("Fix the login")).toBeNull();

      await choose("Workspace", "porta");
      expect(screen.getByText("Fix the login")).toBeVisible();
      await click("Edit");
      expect(input()).toHaveValue("Fix the login");
    });

    it("does not come back once it is sent, and neither does its agent", async () => {
      open();
      await agents();
      await choose("Agent", "codex");
      await send("Fix the login");
      await screen.findByRole("button", { name: "Invite" });
      expect(window.location.pathname).toBe("/porta/th_1");

      await newChat();
      expect(input()).toHaveValue("");
      expect(await agents()).toHaveTextContent("Antigravity");
    });
  });

  it("begins each new chat with the usual agent", async () => {
    offer(antigravity, codex);
    window.history.replaceState(null, "", "/porta");
    open();
    await screen.findByRole("combobox", { name: "Agent" });
    await choose("Agent", "codex");
    await userEvent.click(screen.getByRole("button", { name: /New/ }));
    expect(list("Agent")).toHaveTextContent("Antigravity");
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
      await screen.findByRole("dialog", { name: "Invite to this thread" }),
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
    const models = await screen.findByRole("combobox", { name: "Model" });
    await vi.waitFor(() => expect(models).toHaveTextContent("Small"));
    await choose("Model", "Large");
    await userEvent.click(
      await screen.findByRole("button", { name: "Invite" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Create thread" }),
    );
    await screen.findByRole("dialog", { name: "Invite to this thread" });
    const [, creation] = vi
      .mocked(fetch)
      .mock.calls.find(([, options]) => options?.method === "POST")!;
    expect(JSON.parse(creation!.body as string)).toEqual({
      agents: [{ ...thread.sessions[0], model: "Large" }],
    });
  });

  describe("deleting a thread", () => {
    beforeEach(() => {
      threads = [thread];
      window.history.replaceState(null, "", "/porta/th_1");
      open();
    });

    const question = () =>
      within(screen.getByRole("dialog", { name: "Delete “Cache”?" }));
    const confirm = () =>
      userEvent.click(question().getByRole("button", { name: "Delete" }));

    it("shows why it did not work, and keeps the thread open", async () => {
      const entry = await screen.findByText(thread.title, {
        selector: ".sidebar-item-title",
      });
      const row = entry.closest<HTMLElement>(".sidebar-item")!;
      await userEvent.click(
        within(row).getByRole("button", { name: "More options" }),
      );
      await click("Delete");
      expect(requests).not.toContain("DELETE /api/threads/th_1");
      await confirm();
      expect(await question().findByRole("alert")).toHaveTextContent(
        "The disk is full.",
      );
      expect(requests).toContain("DELETE /api/threads/th_1");
      expect(window.location.pathname).toBe("/porta/th_1");
    });

    it("asks the same from its details, and leaves its page", async () => {
      answers["DELETE /api/threads/th_1"] = [200, {}];
      await userEvent.type(await screen.findByLabelText("Message"), "Why?");
      await choose("Who answers", "claude");
      await click("Participants and settings");
      await click("Delete thread");
      threads = [];
      await confirm();
      await vi.waitFor(() => {
        expect(window.location.pathname).toBe("/porta");
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.queryByText(thread.title)).toBeNull();
      });
      const kept = Object.keys(localStorage);
      expect(kept.filter((key) => key.includes("th_1"))).toEqual([]);
    });
  });

  it("searches above the page, also while the list is shut", async () => {
    threads = [thread];
    window.history.replaceState(null, "", "/porta");
    open();
    await click("Collapse sidebar");
    await click("Search");
    const search = within(screen.getByRole("dialog", { name: "Search" }));
    await userEvent.type(search.getByRole("textbox"), "cache");
    await userEvent.click(await search.findByText(thread.title));
    expect(window.location.pathname).toBe("/porta/th_1");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("the project in the header", () => {
    const shown = () =>
      document.querySelector(".main-header-project")?.textContent?.trim();

    it.each([
      ["a thread", "th_1", "website"],
      ["a chat without one", "c1", undefined],
    ])("is that of the list for %s", async (_, id, project) => {
      const elsewhere = { ...conversation, workspaces: [] };
      answers["GET /api/conversations"] = [
        200,
        { trajectorySummaries: { c1: elsewhere } },
      ];
      threads = [{ ...thread, project: { name: "website" }, sessions: [] }];
      // What was open before gave its name to the address.
      window.history.replaceState(null, "", `/porta/${id}`);
      open();
      await vi.waitFor(() => expect(shown()).toBe(project));
    });

    it.each([
      ["thread", "th_9", "This thread does not exist."],
      ["session", "session/local/codex/s9", "This session does not exist."],
    ])("is missing for a %s that does not exist", async (_, path, problem) => {
      answers["POST /api/threads"] = [404, { error: problem }];
      window.history.replaceState(null, "", `/porta/${path}`);
      open();
      expect(await screen.findByRole("alert")).toHaveTextContent(problem);
      expect(shown()).toBeUndefined();
    });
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

    it("says why", async () => {
      offer(off(antigravity, "Antigravity is not running."));
      open();
      const page = within(screen.getByRole("main"));
      expect(await page.findByRole("alert")).toHaveTextContent(
        /^Antigravity is not running\.$/,
      );
      // The list has the chats.
      expect(await screen.findByText(conversation.summary)).toBeVisible();
      cleanup();

      // It says why there are none.
      answers["GET /api/conversations"] = [200, { trajectorySummaries: {} }];
      open();
      expect(await screen.findByText("No agent is running.")).toBeVisible();
    });

    it("says why the only one does not work", async () => {
      offer(off(codex, "Sign in first."));
      open();
      expect(await screen.findByText("Sign in first.")).toBeVisible();
      expect(list("Agent")).toHaveTextContent("codex");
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
      expect(await screen.findByText("No answer")).toBeVisible();
    });

    it("keeps a message to one that is gone until the human chooses another", async () => {
      offer(antigravity, codex);
      open();
      await screen.findByRole("combobox", { name: "Agent" });
      await choose("Agent", "codex");
      const input = () => screen.getByRole("textbox");
      await userEvent.type(input(), "Fix the login");

      offer(antigravity);
      comeBack();
      expect(
        await screen.findByText(/^This agent is off on desktop\./),
      ).toBeVisible();
      expect(list("Agent")).toHaveTextContent("Choose an agent");
      expect(input()).toBeDisabled();

      await choose("Agent", "Antigravity");
      expect(screen.queryByText(/^This agent is off/)).toBeNull();
      expect(input()).toHaveValue("Fix the login");
    });
  });

  it("does not hand a message that is being written to another agent", async () => {
    offer(codex);
    window.history.replaceState(null, "", "/porta");
    open();
    const agents = await screen.findByRole("combobox", { name: "Agent" });
    const input = screen.getByRole("textbox", { name: "Message" });
    await userEvent.type(input, "Fix the login");

    // The server has Antigravity as well now. It would be the usual choice.
    offer(antigravity, codex);
    comeBack();
    await userEvent.click(agents);
    await screen.findByRole("option", { name: "Antigravity" });
    await userEvent.keyboard("{Escape}");
    expect(agents).toHaveTextContent("codex");
    expect(input).toHaveValue("Fix the login");
  });

  it("does not begin outside of the project because Porta was away", async () => {
    offer(antigravity);
    const lost = ["GET /api/workspaces", "GET /api/conversations"];
    for (const request of lost)
      answers[request] = [500, { error: "No answer" }];
    window.history.replaceState(null, "", "/porta");
    open();
    await userEvent.type(await screen.findByRole("textbox"), "Fix the login");
    expect(await screen.findByText("No answer")).toBeVisible();
    expect(sendButton()).toBeDisabled();

    for (const request of lost) delete answers[request];
    answers["POST /api/conversations"] = [200, { cascadeId: "c2" }];
    answers["POST /api/conversations/c2/messages"] = [200, {}];
    await comeBack();
    await vi.waitFor(() => expect(sendButton()).toBeEnabled());
    await userEvent.click(sendButton());
    await vi.waitFor(() => expect(window.location.pathname).toBe("/porta/c2"));
    expect(sent()).toMatchObject({
      workspaceFolderAbsoluteUri: "file:///work/porta",
    });
  });

  it("goes to the start page from an address that it does not know", async () => {
    window.history.replaceState(null, "", "/home/me/porta/cache.ts:42");
    open();
    await vi.waitFor(() => expect(window.location.pathname).toBe("/porta"));
  });

  it("begins nowhere else while Antigravity has only just started", async () => {
    offer(antigravity);
    const answerHealth = answerLater("GET /api/health");
    answers["GET /api/workspaces"] = [200, { workspaceInfos: [] }];
    // No conversation tells that there is something new.
    answers["GET /api/conversations"] = [200, { trajectorySummaries: {} }];
    window.history.replaceState(null, "", "/porta");
    open();
    const input = screen.getByRole("textbox", { name: "Message" });
    await vi.waitFor(() => expect(requests).toContain("GET /api/workspaces"));
    await act(async () => {});
    expect(input).toBeDisabled();

    const answerWorkspaces = answerLater("GET /api/workspaces");
    await answerHealth({
      languageServers: [{}],
      contractVersion: CONTRACT_VERSION,
    });
    await userEvent.type(input, "Fix the login");
    expect(sendButton()).toBeDisabled();
    const workspaceUri = "file:///work/porta";
    await answerWorkspaces({ workspaceInfos: [{ workspaceUri }] });
    expect(list("Workspace")).toHaveTextContent("porta");
    expect(sendButton()).toBeEnabled();
  });

  describe("what the human writes goes along", () => {
    const written = "And run the tests";
    const field = () => screen.getByRole("textbox", { name: "Message" });

    it("to a chat that has just begun, and not to the next one", async () => {
      offer(codex);
      const answerCreation = answerLater("POST /api/threads");
      window.history.replaceState(null, "", "/porta");
      open();
      await screen.findByRole("combobox", { name: "Agent" });
      await send("Fix the login");
      await userEvent.type(field(), written);
      pick(image("a"));
      threads = [thread];
      await answerCreation({ thread, created: true });
      await screen.findByRole("button", { name: "Invite" });
      expect(window.location.pathname).toBe("/porta/th_1");
      expect(field()).toHaveValue(written);
      expect(previews()).toHaveLength(1);

      await userEvent.click(screen.getByRole("button", { name: /New/ }));
      expect(field()).toHaveValue("");
      expect(previews()).toHaveLength(0);
    });

    it("to the next chat if it does not belong to the one that begins", async () => {
      offer(antigravity);
      answers["POST /api/conversations"] = [503, { error: "Not now." }];
      window.history.replaceState(null, "", "/porta");
      open();
      await send("Fix the login");
      await screen.findByText("Failed to send: Not now.");
      await userEvent.type(field(), written);
      pick(image("a"));

      answers["POST /api/conversations"] = [200, { cascadeId: "c2" }];
      answers["POST /api/conversations/c2/messages"] = [503, { error: "No." }];
      await click("Send again");
      expect(await screen.findByText("Failed to send: No.")).toBeVisible();
      expect(window.location.pathname).toBe("/porta/c2");
      expect(field()).toHaveValue("");
      expect(previews()).toHaveLength(0);

      await click("New Chat");
      expect(field()).toHaveValue(written);
      expect(previews()).toHaveLength(1);
    });

    it("to the thread that a chat becomes", async () => {
      window.history.replaceState(null, "", "/porta/c1");
      open();
      await screen.findByRole("button", { name: "Invite" });
      await userEvent.type(field(), written);
      pick(image("a"));
      await click("Invite");
      await click("Create thread");
      await screen.findByRole("dialog", { name: "Invite to this thread" });
      expect(field()).toHaveValue(written);
      expect(previews()).toHaveLength(1);
    });
  });

  it("still knows whom a picture is for after a look at another page", async () => {
    threads = [thread];
    window.history.replaceState(null, "", "/porta/th_1");
    open();
    const receiver = () =>
      screen.findByRole("combobox", { name: "Who answers" });
    await receiver();
    await choose("Who answers", "claude");
    pick(image("a"));
    await userEvent.click(screen.getByRole("button", { name: /New/ }));
    await userEvent.click(await screen.findByText(thread.title));
    expect(previews()).toHaveLength(1);
    expect(await receiver()).toHaveTextContent("claude");
  });

  it("keeps pictures with their chat, whichever agent gets them", async () => {
    offer(antigravity, codex);
    window.history.replaceState(null, "", "/porta");
    open();
    await screen.findByRole("combobox", { name: "Agent" });
    expect(list("Agent")).toHaveTextContent("Antigravity");
    pick(image("a"));
    await choose("Agent", "codex");
    expect(list("Agent")).toHaveTextContent("codex");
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

    // It stays until somebody has decided about it.
    await userEvent.click(item);
    await userEvent.click(newChat);
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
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
    expect(await screen.findByText("Failed to send: offline")).toBeVisible();
    expect(screen.getByText("Do not lose me")).toBeVisible();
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
    await choose("Agent", "codex");
    await userEvent.type(screen.getByRole("textbox"), "Fix the login");
    await breakLine();
    expect(await screen.findByText("Failed to send: offline")).toBeVisible();
    expect(screen.getByText("To Antigravity")).toBeVisible();
    expect(list("Agent")).toHaveTextContent("codex");

    await userEvent.click(sendButton());
    // The address of the thread is there a moment before its page is.
    await screen.findByRole("button", { name: "Invite" });
    expect(window.location.pathname).toBe("/porta/th_1");
    await userEvent.click(newChat);
    expect(screen.getByText("Plan the trip")).toBeVisible();
  });

  describe("after a look at another page", () => {
    /** The next chat is for Codex, and Antigravity has not answered yet. */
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
      await choose("Agent", "codex");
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
        expect(list("Agent")).toHaveTextContent("codex");
        expect(screen.getByRole("textbox")).toHaveValue("Fix the login");
        const others = screen.queryAllByText("Plan the trip");
        expect(others).toHaveLength(state === "lost" ? 1 : 0);
      },
    );

    it("tells that a message failed while the next one is for the same agent", async () => {
      const { breakLine, newChat } = await prepare();
      await choose("Agent", "Antigravity");
      await userEvent.type(screen.getByRole("textbox"), "Water the roses");
      await lookAtChat();
      await breakLine();
      await newChat();
      expect(screen.getByText("Failed to send: offline")).toBeVisible();
      expect(list("Agent")).toHaveTextContent("Antigravity");
      expect(screen.getByRole("textbox")).toHaveValue("Water the roses");
    });
  });

  it("says in the list and on the page that Porta cannot be reached", async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    window.history.replaceState(null, "", "/porta");
    open();
    const places = await screen.findAllByRole("alert");
    expect(places.map(({ textContent }) => textContent)).toEqual([
      "Porta cannot be reached.",
      "Porta cannot be reached.",
    ]);
  });

  it("says why the conversations are not there while it has nothing else", async () => {
    offer(antigravity);
    answers["GET /api/conversations"] = [502, { error: "No answer" }];
    window.history.replaceState(null, "", "/porta");
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("No answer");
    cleanup();

    threads = [thread];
    open();
    await screen.findByText(thread.title);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why the threads are not there", async () => {
    const error = "Another Porta server is using this folder.";
    answers["GET /api/threads"] = [503, { error }];
    window.history.replaceState(null, "", "/porta");
    open();
    expect(await screen.findByText(error)).toBeVisible();
    expect(await screen.findByText(conversation.summary)).toBeVisible();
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
