import { StrictMode } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { chatOutbox, NEW_CHAT, newChatOutbox } from "../api/outboxes";
import {
  CONTRACT_VERSION,
  type EnvironmentInfo,
  type ThreadSummary,
} from "../contract";
import { draftStore, placeStore } from "../hooks/useDraftText";
import { image, pick, previews } from "../test/images";
import { at, environment, snapshot } from "../test/threads";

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
  const agentsOff = [{ adapterId: "claude-code", name: "Claude Code" }];
  const environments = [environment({ agents, agentsOff })];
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

    it("goes on looking after a visit to the settings", async () => {
      const answerSessions = answerLater("GET /api/sessions");
      open();
      const click = async (name: RegExp) =>
        userEvent.click(await screen.findByRole("button", { name }));
      await click(/Settings/);
      expect(window.location.pathname).toBe("/unknown/settings");
      await click(/Back/);
      expect(window.location.pathname).toBe("/");

      await answerSessions(sessions);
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
      await screen.findByText(session.title);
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
    const folders = () => screen.getByRole("combobox", { name: "Folder" });
    const agents = () => screen.findByRole("combobox", { name: "Agent" });
    const isForCodex = () =>
      vi.waitFor(async () => expect(await agents()).toHaveValue("local/codex"));
    const enterFolder = async (path: string) => {
      await userEvent.selectOptions(folders(), "Other folder…");
      await userEvent.type(
        screen.getByRole("textbox", { name: "Path of the folder" }),
        path,
      );
    };
    /** An iPhone does that when the human taps on a notification. */
    const loadAnew = (path: string) => {
      cleanup();
      window.history.replaceState(null, "", path);
      open();
    };

    beforeEach(() => window.history.replaceState(null, "", "/porta"));

    it.each([
      ["a notification has opened its page", "/porta/th_1", antigravity],
      ["Porta has started again", "/porta", antigravity],
      ["Codex was the only one", "/porta", off(antigravity, "Not running.")],
    ])("is still there for its agent when %s", async (_, path, other) => {
      offer(other, codex);
      open();
      if (other === antigravity)
        await userEvent.selectOptions(await agents(), "codex");
      await isForCodex();
      await userEvent.type(screen.getByRole("textbox"), "Fix the login");

      offer(antigravity, codex);
      loadAnew(path);
      await newChat();
      expect(screen.getByRole("textbox")).toHaveValue("Fix the login");
      await vi.waitFor(() => expect(sendButton()).toBeEnabled());
      await isForCodex();
    });

    /** What the start page would open now. */
    const openWebsiteFirst = () => {
      const paths = ["work/website", "old/website", "work/porta"];
      const workspaceInfos = paths.map((path) => ({
        workspaceUri: `file:///${path}`,
      }));
      answers["GET /api/workspaces"] = [200, { workspaceInfos }];
    };

    it.each([
      ["a notification has opened another", "/website/th_1", "/work/porta"],
      ["the app has started again", "/", "/old/porta"],
    ])("goes to its project and folder when %s", async (_, path, cwd) => {
      offer(antigravity, codex);
      open();
      await userEvent.selectOptions(await agents(), "codex");
      if (cwd !== "/work/porta") await enterFolder(cwd);
      await userEvent.type(input(), "Fix the login");

      openWebsiteFirst();
      loadAnew(path);
      await newChat();
      expect(window.location.pathname).toBe("/porta");
      expect(input()).toHaveValue("Fix the login");
      await vi.waitFor(() => expect(sendButton()).toBeEnabled());
      await userEvent.click(sendButton());
      await screen.findByRole("button", { name: "Invite" });
      expect(sent()).toMatchObject({ agents: [{ adapterId: "codex", cwd }] });
    });

    it("goes where the human chooses after writing it", async () => {
      offer(antigravity, codex);
      openWebsiteFirst();
      open();
      const comeBackLater = async () => {
        loadAnew("/porta/th_1");
        await newChat();
        await isForCodex();
      };
      await userEvent.type(input(), "Fix the login");
      await userEvent.selectOptions(await agents(), "codex");
      await comeBackLater();
      await userEvent.selectOptions(folders(), "/old/website");
      expect(window.location.pathname).toBe("/website");
      await comeBackLater();
      expect(window.location.pathname).toBe("/website");
      expect(folders()).toHaveValue("/old/website");
      await enterFolder("/new/website");
      await comeBackLater();
      expect(folders()).toHaveValue("/new/website");
    });

    it("stays in its folder while a copy of the project is used", async () => {
      const [original, copy] = ["/home/me/porta", "/home/me/porta/porta"];
      /** The page would open the first one. */
      const use = async (...paths: string[]) => {
        const sessions = paths.map((path, index) => ({
          ...session,
          nativeSessionId: path,
          project: { name: "porta", path },
          updatedAt: at(9 - index),
        }));
        answers["GET /api/sessions"] = [
          200,
          { sessions, problems: [], truncated: false },
        ];
        // The page does not look again twice in a row.
        await vi.waitFor(async () => {
          await comeBack();
          const [first] = folders().querySelectorAll("option");
          expect(first.value).toBe(paths[0]);
        }, 5_000);
      };
      offer(codex);
      open();
      await use(copy, original);
      expect(folders()).toHaveValue(copy);
      await use(original, copy);
      expect(folders()).toHaveValue(original);

      // All of it at once, as from the microphone of a phone.
      await userEvent.click(input());
      await userEvent.paste("Fix the login");
      await use(copy, original);
      expect(folders()).toHaveValue(original);
      loadAnew("/porta");
      await use(copy, original);
      expect(folders()).toHaveValue(original);
    });

    it("can be for a project with the name of the settings", async () => {
      const workspaceInfos = ["porta", "settings"].map((name) => ({
        workspaceUri: `file:///work/${name}`,
      }));
      answers["GET /api/workspaces"] = [200, { workspaceInfos }];
      open();
      await userEvent.type(input(), "Fix the login");
      await vi.waitFor(() => expect(folders()).toHaveValue("/work/porta"));
      await userEvent.selectOptions(folders(), "settings");
      await newChat();
      expect(window.location.pathname).toBe("/settings");
      expect(input()).toHaveValue("Fix the login");

      await click("Settings");
      expect(window.location.pathname).toBe("/settings/settings");
      expect(screen.getByRole("heading", { name: "Settings" })).toBeVisible();
    });

    it("belongs to the project that Porta finds meanwhile", async () => {
      const answerWorkspaces = answerLater("GET /api/workspaces");
      window.history.replaceState(null, "", "/");
      open();
      await userEvent.type(input(), "Fix the login");
      const workspaceUri = "file:///work/porta";
      await answerWorkspaces({ workspaceInfos: [{ workspaceUri }] });
      await vi.waitFor(() => expect(window.location.pathname).toBe("/porta"));

      // A new copy of it comes first in the list.
      const workspaceInfos = ["old", "work"].map((folder) => ({
        workspaceUri: `file:///${folder}/porta`,
      }));
      answers["GET /api/workspaces"] = [200, { workspaceInfos }];
      loadAnew("/website/th_1");
      await newChat();
      expect(window.location.pathname).toBe("/porta");
      await within(folders()).findByText("porta (/old/porta)");
      expect(folders()).toHaveValue("/work/porta");
    });

    it("is kept for its agent, but not for one that was only a guess", async () => {
      const health = { languageServers: [], contractVersion: CONTRACT_VERSION };
      offer(off(antigravity, "Not running."), codex);
      const answerHealth = answerLater("GET /api/health");
      open();
      await userEvent.type(input(), "Fix");
      await answerHealth(health);
      await isForCodex();
      answers["GET /api/health"] = [200, health];
      loadAnew("/porta");
      await isForCodex();
      await userEvent.type(input(), " the login");

      // Antigravity starts. Somebody writes on before the page knows its agents.
      offer(antigravity, codex);
      answerLater("GET /api/health");
      loadAnew("/porta");
      await userEvent.type(input(), " page");
      delete answers["GET /api/health"];
      loadAnew("/porta");
      await isForCodex();
      expect(input()).toHaveValue("Fix the login page");
    });

    it("stays in its project when another page of a new chat is passed", async () => {
      window.history.replaceState(null, "", "/website");
      open();
      await userEvent.click(await screen.findByText(conversation.summary));
      await newChat();
      expect(window.location.pathname).toBe("/porta");
      await userEvent.type(input(), "Fix the login");

      const goBack = () =>
        act(async () => {
          const isBack = new Promise((resolve) =>
            window.addEventListener("popstate", resolve, { once: true }),
          );
          window.history.back();
          await isBack;
        });
      await goBack();
      expect(window.location.pathname).toBe("/porta/c1");
      await goBack();
      expect(window.location.pathname).toBe("/porta");
      expect(input()).toHaveValue("Fix the login");
    });

    it("stays in its project when another window shows it", async () => {
      vi.stubGlobal("innerWidth", 400);
      window.history.replaceState(null, "", "/website");
      open();
      // Somebody writes it in the other window.
      draftStore.set(NEW_CHAT, "Fix the login");
      placeStore.set({ project: "porta" });
      await click("Open menu");
      expect(input()).toHaveValue("Fix the login");
      expect(window.location.pathname).toBe("/porta");
    });

    it("goes back to its project when it was not sent", async () => {
      offer(codex);
      openWebsiteFirst();
      answers["POST /api/threads"] = [503, { error: "Codex is gone." }];
      open();
      await agents();
      await send("Fix the login");
      await screen.findByText("Not sent. Codex is gone.");
      await userEvent.selectOptions(folders(), "/work/website");
      expect(window.location.pathname).toBe("/website");

      await click("Edit");
      expect(window.location.pathname).toBe("/porta");
      expect(folders()).toHaveDisplayValue("porta");
      expect(input()).toHaveValue("Fix the login");
    });

    it("leads nowhere while it is only a stray blank", async () => {
      open();
      await userEvent.type(input(), " ");
      loadAnew("/website/th_1");
      await newChat();
      expect(window.location.pathname).toBe("/website");
    });

    it("does not lead to the project of an earlier text", async () => {
      open();
      await userEvent.type(input(), "Fix the login");
      await userEvent.clear(input());

      openWebsiteFirst();
      loadAnew("/unknown");
      await userEvent.type(input(), "Plan the trip");
      await newChat();
      await vi.waitFor(() => expect(window.location.pathname).toBe("/website"));
    });

    it("does not come back once it is sent", async () => {
      offer(codex);
      open();
      await agents();
      await send("Fix the login");
      await screen.findByRole("button", { name: "Invite" });

      loadAnew("/porta");
      await agents();
      expect(screen.getByRole("textbox")).toHaveValue("");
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
    const models = await screen.findByRole("combobox", { name: "Model" });
    await vi.waitFor(() => expect(models).toHaveDisplayValue("Small"));
    await userEvent.selectOptions(models, "Large");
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
        selector: ".entry-title",
      });
      const row = entry.closest<HTMLElement>(".sidebar-row")!;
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
      const agents = screen.getByRole("group", { name: "Who answers" });
      await userEvent.click(
        within(agents).getByRole("button", { name: "claude" }),
      );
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
      document.querySelector(".main-header-project")?.textContent;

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

    it("says why, and how to switch on the others", async () => {
      offer(off(antigravity, "Antigravity is not running."));
      open();
      const page = within(screen.getByRole("main"));
      expect(await page.findByRole("alert")).toHaveTextContent(
        /^Antigravity is not running\.$/,
      );
      expect(page.getByText(/PORTA_AGENTS=/)).toBeVisible();
      // The list says it in a few words, on every page.
      expect(await screen.findByText("No agent is running.")).toBeVisible();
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
      expect(await screen.findByText("No answer")).toBeVisible();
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

  it.each([
    ["the last one that was asked", "codex", [antigravity, codex]],
    ["the only one that is on", undefined, [codex]],
  ])("asks %s, even if somebody types at once", async (_, last, agents) => {
    offer(...agents);
    if (last) {
      const newChatAgent = { environmentId: "local", adapterId: last };
      localStorage.setItem("porta:settings", JSON.stringify({ newChatAgent }));
    }
    const answerHealth = answerLater("GET /api/health");
    window.history.replaceState(null, "", "/porta");
    open();
    const input = screen.getByRole("textbox", { name: "Message" });
    await userEvent.type(input, "Fix the login");
    if (last) expect(input).toHaveAttribute("placeholder", `Ask ${last}`);
    await answerHealth({
      languageServers: [{}],
      contractVersion: CONTRACT_VERSION,
    });
    const list = await screen.findByRole("combobox", { name: "Agent" });
    await vi.waitFor(() => expect(list).toHaveValue("local/codex"));
    expect(input).toHaveValue("Fix the login");
    expect(input).toBeEnabled();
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
    await userEvent.type(await screen.findByRole("textbox"), "Fix the login");
    const folders = screen.getByRole("combobox", { name: "Folder" });
    expect(folders).toHaveDisplayValue("No folder");
    expect(sendButton()).toBeEnabled();

    const answerWorkspaces = answerLater("GET /api/workspaces");
    await answerHealth({
      languageServers: [{}],
      contractVersion: CONTRACT_VERSION,
    });
    expect(sendButton()).toBeDisabled();
    const workspaceUri = "file:///work/porta";
    await answerWorkspaces({ workspaceInfos: [{ workspaceUri }] });
    expect(folders).toHaveDisplayValue("porta");
    expect(sendButton()).toBeEnabled();
  });

  it("knows the folder once its project is open in Antigravity as well", async () => {
    offer(antigravity);
    const workspaceInfos = [{ workspaceUri: "file:///work/website" }];
    answers["GET /api/workspaces"] = [200, { workspaceInfos }];
    answers["GET /api/conversations"] = [200, { trajectorySummaries: {} }];
    window.history.replaceState(null, "", "/porta");
    open();
    const folders = await screen.findByRole("combobox", { name: "Folder" });
    await vi.waitFor(() =>
      expect(folders).toHaveDisplayValue("Choose a folder"),
    );

    delete answers["GET /api/workspaces"];
    comeBack();
    await vi.waitFor(() => expect(folders).toHaveDisplayValue("porta"));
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
      await screen.findByText("Not sent. Not now.");
      await userEvent.type(field(), written);
      pick(image("a"));

      answers["POST /api/conversations"] = [200, { cascadeId: "c2" }];
      answers["POST /api/conversations/c2/messages"] = [503, { error: "No." }];
      await click("Send again");
      expect(await screen.findByText("Not sent. No.")).toBeVisible();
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
      await screen.findByRole("dialog", { name: "Invite an agent" });
      expect(field()).toHaveValue(written);
      expect(previews()).toHaveLength(1);
    });
  });

  it("still knows whom a picture is for after a look at another page", async () => {
    threads = [thread];
    window.history.replaceState(null, "", "/porta/th_1");
    open();
    const claude = async () =>
      within(
        await screen.findByRole("group", { name: "Who answers" }),
      ).getByRole("button", { name: "claude" });
    await userEvent.click(await claude());
    pick(image("a"));
    await userEvent.click(screen.getByRole("button", { name: /New/ }));
    await userEvent.click(await screen.findByText(thread.title));
    expect(previews()).toHaveLength(1);
    expect(await claude()).toHaveAttribute("aria-pressed", "true");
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
    expect(screen.getByText("Not sent. offline")).toBeVisible();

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
    expect(await screen.findByText("Not sent. offline")).toBeVisible();
    expect(screen.getByText("Do not lose me")).toBeVisible();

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
    expect(await screen.findByText("Not sent. offline")).toBeVisible();
    expect(screen.getByText("To Antigravity")).toBeVisible();
    expect(agents).toHaveValue("local/codex");

    await userEvent.click(sendButton());
    // The address of the thread is there a moment before its page is.
    await screen.findByRole("button", { name: "Invite" });
    expect(window.location.pathname).toBe("/porta/th_1");
    await userEvent.click(newChat);
    expect(screen.getByText("Plan the trip")).toBeVisible();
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
        const others = screen.queryAllByText("Plan the trip");
        expect(others).toHaveLength(state === "lost" ? 1 : 0);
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
      expect(screen.getByText("Not sent. offline")).toBeVisible();
      expect(screen.getByPlaceholderText("Ask Antigravity")).toHaveValue(
        "Water the roses",
      );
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
    expect(screen.getByRole("textbox")).toBeEnabled();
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
