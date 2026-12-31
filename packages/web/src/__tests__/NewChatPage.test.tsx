import { useEffect, useState } from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { chatOutbox, NEW_CHAT, newChatOutbox } from "../api/outboxes";
import { agentsApi, threadsApi } from "../api/threads";
import { NewChatPage, type NewChatChoice } from "../components/NewChatPage";
import type { AgentInfo, AgentRef, ThreadSummary } from "../contract";
import { addressStore } from "../hooks/useAddress";
import type { AgentDirectory } from "../hooks/useAgentDirectory";
import { useImagePicker } from "../hooks/useImagePicker";
import { image, pick, previews, uploaded } from "../test/images";
import { choose, list } from "../test/select";
import { at, environment, MODELS, snapshot } from "../test/threads";

vi.mock("../api/threads");

const create = vi.mocked(threadsApi.create);
const startConversation = vi.spyOn(api, "startConversation");
const sendMessage = vi.spyOn(api, "sendMessage");
const created = {
  thread: snapshot().thread as ThreadSummary,
  created: true,
};
const started = { id: "th_1", url: "/porta/th_1" };
const lost = new Error("The connection was lost.");

const [codexInfo, claudeInfo] = environment().agents;
const antigravityInfo: AgentInfo = {
  ...codexInfo,
  adapterId: "antigravity",
  name: "Antigravity",
  capabilities: { ...codexInfo.capabilities, accessLevels: [] },
};
const all = [antigravityInfo, codexInfo, claudeInfo];
const agent = (adapterId: string): AgentRef => ({
  environmentId: "local",
  adapterId,
});

const modelChoice = {
  list: { models: [], failed: false, load: () => {} },
  model: "MODEL_1",
  modelName: "Large",
  setModel: () => {},
  mode: "conversational" as const,
  setMode: () => {},
};

const onStarted = vi.fn();
const onProjectChange = vi.fn();
/** What the human has chosen. It stays when they go to another page. */
let kept: NewChatChoice;

interface Options {
  first?: string;
  agents?: AgentInfo[];
  project?: string;
  isFindingProject?: boolean;
  /** Why Antigravity cannot be asked. */
  antigravityProblem?: string;
  sessions?: AgentDirectory["sessions"];
  workspaces?: AgentDirectory["workspaces"];
}

/** The page of `project`, until the human chooses another one there. */
function Page({
  first = "codex",
  agents = all,
  project: given = "website",
  isFindingProject = false,
  antigravityProblem,
  sessions = [],
  workspaces = [
    { uri: "file:///work/porta", name: "porta" },
    { uri: "file:///work/website", name: "website" },
  ],
}: Options) {
  const [text, setText] = useState("");
  const [choice, setChoice] = useState(kept);
  useEffect(() => void (kept = choice), [choice]);
  const [moved, setMoved] = useState({ from: "", to: "" });
  const project = moved.from === given ? moved.to : given;
  return (
    <NewChatPage
      choice={{ agent: agent(first), ...choice }}
      onChoose={setChoice}
      isConnected={!antigravityProblem}
      antigravityProblem={antigravityProblem}
      projectSlug={project}
      onProjectChange={(name) => {
        onProjectChange(name);
        setMoved({ from: given, to: name });
      }}
      isFindingProject={isFindingProject}
      directory={{
        threads: [],
        environments: [environment({ agents })],
        sessions,
        missing: [],
        workspaces,
        refresh: () => {},
      }}
      modelChoice={modelChoice}
      text={text}
      onTextChange={setText}
      picker={useImagePicker(null)}
      onMenuToggle={() => {}}
      onStarted={onStarted}
    />
  );
}

const field = () => screen.getByRole("textbox", { name: "Message" });
const click = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));
const say = (text: string) => userEvent.type(field(), `${text}{Enter}`);

/** The lists in one part of the page. */
const listsIn = (place: string) =>
  [...document.querySelectorAll(`${place} [role=combobox]`)].map((element) =>
    element.getAttribute("aria-label"),
  );
const failure = () => screen.findByRole("alert");

beforeEach(() => {
  kept = {};
  localStorage.clear();
  newChatOutbox.clear(NEW_CHAT);
  chatOutbox.clear("c2");
  vi.resetAllMocks();
  vi.mocked(agentsApi.models).mockResolvedValue(MODELS);
});

describe("NewChatPage", () => {
  describe("access on a phone", () => {
    const codex = {
      ...codexInfo,
      capabilities: {
        ...codexInfo.capabilities,
        accessLevels: [
          ...codexInfo.capabilities.accessLevels,
          { level: "auto" as const, name: "Approve for me", description: "" },
        ],
      },
    };
    const resize = (width: number) => {
      vi.stubGlobal("innerWidth", width);
      act(() => void window.dispatchEvent(new Event("resize")));
    };
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("moves the control without changing a draft's permissions", async () => {
      resize(390);
      render(<Page agents={[codex, claudeInfo]} />);
      expect(listsIn("header")).toEqual(["Access"]);
      expect(listsIn(".chat-input-wrap")).toEqual(["Model"]);
      expect(list("Access")).toHaveTextContent("Auto");
      resize(900);
      expect(listsIn(".chat-input-wrap")).toEqual(["Model", "Access"]);
      expect(list("Access")).toHaveTextContent("Auto");
      await choose("Access", "Ask first");
      resize(360);
      await choose("Agent", "codex");
      expect(list("Access")).toHaveTextContent("Ask first");
      await choose("Access", "Full access");
      await click("Cancel");
      expect(list("Access")).toHaveTextContent("Ask first");
      await choose("Agent", "claude");
      expect(list("Access")).toHaveTextContent("Ask first");
    });

    it("does not opt a desktop draft into Auto by narrowing the window", () => {
      resize(1024);
      render(<Page agents={[codex]} />);
      expect(list("Access")).toHaveTextContent("Ask first");
      resize(390);
      expect(listsIn("header")).toEqual(["Access"]);
      expect(list("Access")).toHaveTextContent("Ask first");
    });
  });

  it("looks the same for every agent", async () => {
    render(<Page />);
    for (const { name, adapterId } of all) {
      await choose("Agent", name);
      expect(listsIn(".chat-empty")).toEqual(["Agent", "Workspace"]);
      expect(listsIn(".chat-input-wrap")).toEqual(
        adapterId === "antigravity"
          ? ["Model", "Planner mode"]
          : ["Model", "Access"],
      );
    }
  });

  it("asks an agent in the folder of the current project", async () => {
    create.mockResolvedValue(created);
    render(<Page />);
    expect(list("Workspace")).toHaveTextContent("website");
    await choose("Access", "Edit files");
    await choose("Model", "Large 2");
    await say("Hello");
    expect(create).toHaveBeenCalledWith({
      project: { name: "website", path: "/work/website" },
      agents: [
        {
          ...agent("codex"),
          access: "edit",
          cwd: "/work/website",
          model: "large",
        },
      ],
      message: { text: "Hello", clientMessageId: expect.any(String) },
    });
    expect(onStarted).toHaveBeenCalledExactlyOnceWith(started, "", false);
    expect(field()).toHaveValue("");
    expect(newChatOutbox.list(NEW_CHAT)).toEqual([]);
  });

  it("begins with Antigravity in the folder that is open there", async () => {
    startConversation.mockResolvedValue({ cascadeId: "c2" });
    sendMessage.mockResolvedValue(undefined);
    render(<Page first="antigravity" />);
    // Its own settings decide what it may do.
    expect(screen.queryByRole("combobox", { name: "Access" })).toBeNull();
    await say("Hello");
    expect(startConversation).toHaveBeenCalledExactlyOnceWith(
      "file:///work/website",
      true,
    );
    const [id, , , model, , mode] = sendMessage.mock.calls[0];
    expect([id, model, mode]).toEqual(["c2", "MODEL_1", "conversational"]);
    expect(onStarted).toHaveBeenCalledExactlyOnceWith(
      { id: "c2", url: "/website/c2" },
      "",
      false,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("offers no choice of agents and access when there is only Antigravity", () => {
    render(<Page first="antigravity" agents={[antigravityInfo]} />);
    expect(listsIn(".chat-empty")).toEqual(["Workspace"]);
    expect(listsIn(".chat-input-wrap")).toEqual(["Model", "Planner mode"]);
    expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
  });

  it("shows that the agent starts, and nothing to choose until then", async () => {
    create.mockReturnValue(new Promise(() => {}));
    render(<Page />);
    await say("Hello");
    expect(screen.getByText("Hello")).toBeVisible();
    expect(document.querySelector(".main-header-agents")).toHaveTextContent(
      /^codex\s*Starting…$/,
    );
    expect(screen.queryByRole("combobox", { name: "Agent" })).toBeNull();

    // The next message is for a chat that is not there yet.
    await say("And then?");
    expect(create).toHaveBeenCalledOnce();
    expect(field()).toHaveValue("And then?");
  });

  it("does not begin a second chat when the first try got lost", async () => {
    create.mockRejectedValueOnce(lost);
    create.mockResolvedValue(created);
    const { unmount } = render(<Page />);
    pick(image("a"));
    await say("Hello");
    expect(await failure()).toHaveTextContent(
      "Failed to send: The connection was lost.",
    );
    expect(screen.queryByText("Start a conversation")).toBeNull();
    expect(previews()).toHaveLength(0);

    // Somebody looks at another page in between.
    unmount();
    render(<Page />);
    expect(screen.getByText("Hello")).toBeVisible();
    expect(screen.getByText("Start a conversation")).toBeVisible();
    await click("Send again");
    const [first, second] = create.mock.calls.map(([body]) => body);
    expect(second).toEqual(first);
    expect(first.message!.images).toEqual([uploaded("a")]);
    expect(onStarted).toHaveBeenCalledExactlyOnceWith(started, "", false);
    expect(newChatOutbox.list(NEW_CHAT)).toEqual([]);
  });

  it.each<[string, () => Promise<unknown>, string, boolean]>([
    ["a text", () => userEvent.type(field(), "Next"), "Next", true],
    ["a picture", async () => pick(image("b")), "", true],
    ["a stray blank", () => userEvent.type(field(), " "), " ", false],
  ])(
    "tells what is for the next chat when it sends one again: %s",
    async (_, add, text, isForNext) => {
      create.mockRejectedValueOnce(lost).mockResolvedValueOnce(created);
      render(<Page />);
      await say("Hello");
      await failure();
      await add();
      await click("Send again");
      const [call] = onStarted.mock.calls;
      expect(call).toEqual([started, text, isForNext]);
      expect(field()).toHaveValue(text);
    },
  );

  it("goes back to what is usual when the human takes another agent", async () => {
    create.mockResolvedValue(created);
    render(<Page />);
    await choose("Access", "Edit files");
    await choose("Model", "Large 2");
    await choose("Agent", "claude");
    expect(list("Access")).toHaveTextContent("Ask first");
    expect(list("Model")).toHaveTextContent("Small 2");
    await say("Hello");
    // The agent knows itself which model that is.
    expect(create.mock.calls[0][0].agents).toEqual([
      { ...agent("claude"), access: "ask", cwd: "/work/website" },
    ]);
  });

  /** Uses the window that a thread has for this. */
  const bringIn = async (name: string, model?: string) => {
    await click("Invite");
    const dialog = screen.getByRole("dialog");
    await choose("Agent", name, dialog);
    if (model) await choose("Model", model, dialog);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Invite" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  };

  it("completes the numbered handle of a second session before the first send", async () => {
    create.mockResolvedValue(created);
    kept = { others: [{ ...agent("codex"), nativeSessionId: "s2" }] };
    render(<Page />);
    await userEvent.type(field(), "@co");
    await userEvent.click(screen.getByRole("option", { name: /@codex-2/ }));
    expect(field()).toHaveValue("@codex-2 ");
    await userEvent.keyboard("Review this{Enter}");
    expect(create.mock.calls[0][0].message?.text).toBe("@codex-2 Review this");
  });

  it("follows a numbered session when an earlier invitation is removed", async () => {
    create.mockResolvedValue(created);
    kept = {
      others: ["a", "b"].map((nativeSessionId) => ({
        ...agent("codex"),
        nativeSessionId,
      })),
    };
    render(<Page first="claude" />);
    await userEvent.type(field(), "@co{ArrowDown}{Tab}Review `@codex-2`");
    expect(field()).toHaveValue("@codex-2 Review `@codex-2`");
    await userEvent.click(
      screen.getAllByRole("button", { name: "Remove codex" })[0],
    );
    expect(field()).toHaveValue("@codex Review `@codex-2`");
    await click("Send");
    expect(create.mock.calls[0][0].agents[1].nativeSessionId).toBe("b");
  });

  it("assigns one Driver, retaining that agent when another is removed", async () => {
    create.mockResolvedValue(created);
    render(<Page />);
    await bringIn("Antigravity");
    await bringIn("claude");
    await choose("Driver", "Driver: claude");
    await click("Remove Antigravity");
    await say("Implement the fix");
    expect(
      create.mock.calls[0][0].agents.map(({ adapterId, driver }) => [
        adapterId,
        driver,
      ]),
    ).toEqual([
      ["codex", undefined],
      ["claude", true],
    ]);
  });

  it.each([true, false])(
    "remembers Volunteers from a new group, including after a retry (created: %s)",
    async (fresh) => {
      create.mockResolvedValue({ ...created, created: fresh });
      render(<Page />);
      await bringIn("claude");
      await choose("Reply order", "Everyone (parallel)");
      await choose("Reply order", "Volunteers");
      await say("Who has an idea?");
      expect(create.mock.calls[0][0].message?.volunteers).toBe(true);
      expect(create.mock.calls[0][0].message?.parallel).toBeUndefined();
      expect(addressStore.get(created.thread.id)).toEqual({
        everyone: ["codex", "claude"],
        volunteers: true,
      });
    },
  );

  it("lets a new group give independent answers instead of choosing an order", async () => {
    create.mockResolvedValue(created);
    render(<Page />);
    await bringIn("claude");
    await choose("Reply order", "Everyone (parallel)");
    await say("Separate opinions");
    expect(create.mock.calls[0][0].message?.parallel).toBe(true);
  });

  it("begins with several agents, and asks all of them", async () => {
    create.mockResolvedValue(created);
    render(<Page />);
    await bringIn("claude", "Large 2");
    await bringIn("Antigravity");
    expect(
      screen.getByRole("button", { name: "Remove Antigravity" }),
    ).toBeVisible();
    // What stands in the message field is for the chat, not for one of them.
    expect(listsIn(".chat-input-wrap")).toEqual([]);
    const guest = screen
      .getByRole("button", { name: "Remove claude" })
      .closest<HTMLElement>(".new-chat-agent")!;
    expect(guest).toHaveTextContent("website · Ask first");
    expect(list("Model", guest)).toHaveTextContent("Large 2");
    await choose("Access", "Edit files");

    await say("Hello");
    expect(create).toHaveBeenCalledExactlyOnceWith({
      project: { name: "website", path: "/work/website" },
      agents: [
        { ...agent("codex"), access: "edit", cwd: "/work/website" },
        {
          ...agent("claude"),
          access: "ask",
          cwd: "/work/website",
          model: "large",
        },
        { ...agent("antigravity"), access: "ask", cwd: "/work/website" },
      ],
      message: { text: "Hello", clientMessageId: expect.any(String) },
    });
    expect(onStarted).toHaveBeenCalledExactlyOnceWith(started, "", false);
  });

  it("begins with Antigravity and others in a thread, which has no modes", async () => {
    create.mockResolvedValue(created);
    render(<Page first="antigravity" />);
    await bringIn("codex");
    expect(screen.queryByRole("combobox", { name: "Planner mode" })).toBeNull();
    await say("Hello");
    expect(create.mock.calls[0][0].agents).toEqual([
      {
        ...agent("antigravity"),
        access: "ask",
        cwd: "/work/website",
        model: "Large",
      },
      { ...agent("codex"), access: "ask", cwd: "/work/website" },
    ]);
    expect(startConversation).not.toHaveBeenCalled();
  });

  it("leaves out an agent that was removed again", async () => {
    startConversation.mockResolvedValue({ cascadeId: "c2" });
    sendMessage.mockResolvedValue(undefined);
    render(<Page first="antigravity" />);
    await bringIn("codex");
    await bringIn("claude");
    await click("Remove codex");
    expect(screen.getByRole("button", { name: "Remove claude" })).toBeVisible();
    await click("Remove claude");
    expect(list("Planner mode")).toBeVisible();
    await say("Hello");
    expect(startConversation).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps the agents with a message that was not sent", async () => {
    create.mockRejectedValueOnce(lost).mockResolvedValue(created);
    const { unmount } = render(<Page />);
    await bringIn("claude");
    await say("Hello");
    await failure();
    expect(screen.getByText("To codex and claude")).toBeVisible();

    unmount();
    render(<Page />);
    await click("Remove claude");
    await click("Edit");
    expect(screen.getByRole("button", { name: "Remove claude" })).toBeVisible();
    await userEvent.type(field(), "{Enter}");
    expect(create.mock.lastCall![0].agents).toHaveLength(2);
  });

  it("still shows a message that an earlier version could not send", async () => {
    create.mockRejectedValue(lost);
    const { unmount } = render(<Page />);
    await say("Hello");
    await failure();
    const [{ request }] = newChatOutbox.list(NEW_CHAT);
    delete request.others;
    request.model = "legacy-antigravity-model";
    unmount();
    render(<Page />);
    expect(screen.getByText("To codex")).toBeVisible();
    await click("Send again");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.lastCall![0].agents[0]).not.toHaveProperty("model");
  });

  /** A copy of the project has the same name. */
  const copies = ["work/porta", "work/website", "old/website"].map((path) => ({
    uri: `file:///${path}`,
    name: path.split("/")[1],
  }));

  it("puts a message back with its agent, its folder and its access", async () => {
    create.mockRejectedValue(lost);
    const { unmount } = render(<Page workspaces={copies} />);
    await choose("Workspace", "website/old/website");
    expect(onProjectChange).not.toHaveBeenCalled();
    await choose("Access", "Edit files");
    await say("Hello");
    await failure();

    unmount();
    render(<Page workspaces={copies} />);
    await choose("Agent", "claude");
    await choose("Workspace", "website/work/website");
    await choose("Access", "Ask first");
    await userEvent.type(field(), "Go on");

    await click("Edit");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field()).toHaveValue("Hello\n\nGo on");
    expect(list("Agent")).toHaveTextContent("codex");
    expect(screen.getByText("/old/website")).toBeVisible();
    expect(list("Access")).toHaveTextContent("Edit files");
  });

  it("goes to the page of another project when the human chooses that", async () => {
    create.mockRejectedValue(lost);
    const { unmount } = render(<Page />);
    await choose("Workspace", "porta");
    expect(onProjectChange).toHaveBeenLastCalledWith("porta");
    await say("Hello");
    await failure();
    expect(create.mock.calls[0][0].project?.name).toBe("porta");

    // What was not sent stands on the page of its project.
    unmount();
    render(<Page />);
    expect(screen.queryByText("Hello")).toBeNull();
    await choose("Workspace", "porta");
    expect(screen.getByText("Hello")).toBeVisible();
  });

  it("does not work in another project when this one is not on the machine", async () => {
    create.mockResolvedValue(created);
    render(<Page project="mobile" />);
    expect(list("Workspace")).toHaveTextContent("mobile");
    expect(screen.getByPlaceholderText("Select a project first")).toBe(field());
    // The text is safe already.
    await say("Hello");
    expect(create).not.toHaveBeenCalled();

    await choose("Workspace", "Other folder…");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Path of the folder" }),
      " /work/mobile ",
    );
    await userEvent.type(field(), "{Enter}");
    expect(create.mock.calls[0][0]).toMatchObject({
      agents: [{ cwd: "/work/mobile" }],
      message: { text: "Hello" },
    });
    expect(create.mock.calls[0][0].project).toBeUndefined();
  });

  it("shows the folder as soon as Porta knows it, also after the first words", async () => {
    const { rerender } = render(<Page workspaces={[]} />);
    expect(screen.getByPlaceholderText("Select a project first")).toBe(field());
    await userEvent.type(field(), "Hello");
    rerender(<Page />);
    expect(list("Workspace")).toHaveTextContent("website");
    expect(screen.queryByPlaceholderText("Select a project first")).toBeNull();
  });

  it("stays in the folder that somebody writes for while a copy of it is used", async () => {
    create.mockResolvedValue(created);
    /** The page begins with the first one. */
    const used = (...paths: string[]) =>
      paths.map((path, index) => ({
        environmentId: "local",
        adapterId: "codex",
        nativeSessionId: path,
        title: path,
        project: { name: "website", path },
        updatedAt: at(9 - index),
        activity: "idle" as const,
      }));
    const [one, other] = ["/work/website", "/work/website/website"];
    const { rerender } = render(<Page sessions={used(one, other)} />);
    expect(screen.getByText(one)).toBeVisible();
    rerender(<Page sessions={used(other, one)} />);
    expect(screen.getByText(other)).toBeVisible();

    await userEvent.type(field(), "Hello");
    rerender(<Page sessions={used(one, other)} />);
    expect(screen.getByText(other)).toBeVisible();
    await click("Send");
    expect(create.mock.calls[0][0].agents[0].cwd).toBe(other);
  });

  it("begins with Antigravity outside of any project, but only when there is none", async () => {
    startConversation.mockResolvedValue({ cascadeId: "c2" });
    sendMessage.mockResolvedValue(undefined);
    const page = (isFindingProject: boolean) => (
      <Page
        first="antigravity"
        project="mobile"
        workspaces={[]}
        isFindingProject={isFindingProject}
      />
    );
    const { rerender } = render(page(true));
    await say("Hello");
    expect(startConversation).not.toHaveBeenCalled();

    rerender(page(false));
    expect(listsIn(".chat-empty")).toEqual(["Agent"]);
    expect(document.querySelector(".chat-empty-project")).toHaveTextContent(
      "mobile",
    );
    await userEvent.type(field(), "{Enter}");
    expect(startConversation).toHaveBeenCalledWith(undefined, true);
  });

  it("lets nobody begin in another project than the one on the page", async () => {
    startConversation.mockResolvedValue({ cascadeId: "c2" });
    sendMessage.mockResolvedValue(undefined);
    const page = (isFindingProject: boolean) => (
      <Page
        first="antigravity"
        project="mobile"
        isFindingProject={isFindingProject}
      />
    );
    const { rerender } = render(page(true));
    expect(screen.queryByPlaceholderText("Select a project first")).toBeNull();

    // Antigravity has other projects, but not this one.
    rerender(page(false));
    expect(list("Workspace")).toHaveTextContent("mobile");
    expect(screen.getByPlaceholderText("Select a project first")).toBe(field());
    await say("Hello");
    expect(startConversation).not.toHaveBeenCalled();

    await choose("Workspace", "website");
    await userEvent.type(field(), "{Enter}");
    expect(startConversation).toHaveBeenCalledExactlyOnceWith(
      "file:///work/website",
      true,
    );
  });

  it("does not take a folder of one agent over to one that cannot use it", async () => {
    render(<Page />);
    await choose("Workspace", "Other folder…");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Path of the folder" }),
      "/work/mobile",
    );
    await choose("Agent", "claude");
    expect(list("Workspace")).toHaveTextContent("Other folder…");
    await choose("Agent", "Antigravity");
    expect(list("Workspace")).toHaveTextContent("website");

    // It is still the one that the human has chosen.
    await userEvent.type(field(), "Hello");
    await choose("Agent", "claude");
    expect(screen.getByDisplayValue("/work/mobile")).toBeVisible();
  });

  it("knows a Windows folder again under the name that another agent gives it", async () => {
    create.mockResolvedValue(created);
    const project = { name: "website", path: "C:\\Work\\website" };
    render(
      <Page
        first="antigravity"
        sessions={[
          {
            ...agent("codex"),
            nativeSessionId: "s1",
            title: "",
            project,
            updatedAt: at(1),
            activity: "idle",
          },
        ]}
        workspaces={[{ uri: "file:///c%3A/Work/website", name: "website" }]}
      />,
    );
    await userEvent.type(field(), "Hello");
    await choose("Agent", "codex");
    expect(list("Workspace")).toHaveTextContent("website");
    await userEvent.type(field(), "{Enter}");
    expect(create.mock.calls[0][0]).toMatchObject({
      project,
      agents: [{ cwd: project.path }],
    });
  });

  it.each([
    ["codex", all, "To codex", "To codex, /work/website"],
    ["antigravity", [antigravityInfo], undefined, "To /work/website"],
  ])(
    "says where a message of %s goes when the page shows another folder",
    async (first, agents, here, elsewhere) => {
      create.mockRejectedValue(lost);
      startConversation.mockRejectedValue(lost);
      const page = (workspaces: typeof copies) => (
        <Page {...{ first, agents, workspaces }} />
      );
      const sending = render(page(copies));
      await say("Hello");
      await failure();
      sending.unmount();

      const { unmount } = render(page(copies));
      const header = () => document.querySelector(".turn-header")?.textContent;
      expect(header()).toBe(here);
      await choose("Workspace", "website/old/website");
      expect(header()).toBe(elsewhere);

      // Nothing jumps while the page does not have its folders yet.
      unmount();
      kept = {};
      render(page([]));
      expect(header()).toBe(here);
    },
  );

  it("does not take the human away from what they have opened meanwhile", async () => {
    let answer!: (response: typeof created) => void;
    create.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { unmount } = render(<Page />);
    await say("Hello");
    unmount();
    render(<Page />);
    // The next new chat is ready, whatever becomes of the first one.
    expect(screen.queryByText("Hello")).toBeNull();
    expect(list("Agent")).toBeVisible();
    await act(async () => answer(created));
    expect(onStarted).toHaveBeenCalledExactlyOnceWith(
      started,
      undefined,
      false,
    );
  });

  it.each([
    [
      "codex",
      {
        agents: [
          { ...codexInfo, state: "unavailable", detail: "Sign in first." },
        ] as AgentInfo[],
      },
    ],
    ["antigravity", { antigravityProblem: "Sign in first." }],
  ])("says why %s cannot be asked", (first, trouble) => {
    const { rerender } = render(<Page first={first} {...trouble} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign in first.");
    expect(field()).toBeDisabled();
    rerender(<Page first={first} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field()).toBeEnabled();
  });
});
