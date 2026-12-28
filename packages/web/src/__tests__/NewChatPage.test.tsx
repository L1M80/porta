import { useState } from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { chatOutbox, NEW_CHAT, newChatOutbox } from "../api/outboxes";
import { agentsApi, threadsApi } from "../api/threads";
import { NewChatPage } from "../components/NewChatPage";
import type { AgentInfo, AgentRef, ThreadSummary } from "../contract";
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

interface Options {
  first?: string;
  agents?: AgentInfo[];
  project?: string;
  isFindingProject?: boolean;
  unavailable?: string;
  sessions?: AgentDirectory["sessions"];
  workspaces?: AgentDirectory["workspaces"];
}

function Page({
  first = "codex",
  agents = all,
  project = "website",
  isFindingProject = false,
  unavailable,
  sessions = [],
  workspaces = [
    { uri: "file:///work/porta", name: "porta" },
    { uri: "file:///work/website", name: "website" },
  ],
}: Options) {
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState(agent(first));
  return (
    <NewChatPage
      agent={chosen}
      onAgentChange={setChosen}
      unavailable={unavailable}
      project={project}
      onProjectChange={onProjectChange}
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

beforeEach(() => {
  localStorage.clear();
  newChatOutbox.clear(NEW_CHAT);
  chatOutbox.clear("c2");
  vi.resetAllMocks();
  vi.mocked(agentsApi.models).mockResolvedValue(MODELS);
});

describe("NewChatPage", () => {
  it("looks the same for every agent", async () => {
    render(<Page />);
    const listsIn = (place: string) =>
      within(document.querySelector<HTMLElement>(place)!)
        .getAllByRole("combobox")
        .map((element) => element.getAttribute("aria-label"));
    for (const { name, adapterId } of all) {
      await choose("Agent", name);
      expect(listsIn(".new-chat")).toEqual(["Agent", "Folder"]);
      expect(listsIn(".composer-box")).toEqual(
        adapterId === "antigravity" ? ["Model", "Mode"] : ["Model", "Access"],
      );
      expect(field()).toHaveAttribute("placeholder", `Ask ${name}`);
    }
  });

  it("asks an agent in the folder of the current project", async () => {
    create.mockResolvedValue(created);
    render(<Page />);
    expect(list("Folder")).toHaveTextContent("website");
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
    const lists = screen.getAllByRole("combobox");
    expect(lists.map((element) => element.getAttribute("aria-label"))).toEqual([
      "Folder",
      "Model",
      "Mode",
    ]);
  });

  it("shows that the agent starts, and nothing to choose until then", async () => {
    create.mockReturnValue(new Promise(() => {}));
    render(<Page />);
    await say("Hello");
    expect(screen.getByText("Hello")).toBeVisible();
    expect(screen.getByText("To codex")).toBeVisible();
    expect(
      screen.getByRole("region", { name: "codex: Starting…" }),
    ).toBeVisible();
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
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not sent. The connection was lost.",
    );
    expect(list("Agent")).toHaveTextContent("codex");
    expect(previews()).toHaveLength(0);

    // Somebody looks at another page in between.
    unmount();
    render(<Page />);
    expect(screen.getByText("Hello")).toBeVisible();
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
      await screen.findByRole("alert");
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

  it("begins with several agents, and asks all of them", async () => {
    create.mockResolvedValue(created);
    render(<Page />);
    await bringIn("claude", "Large 2");
    await bringIn("Antigravity");
    expect(field()).toHaveAttribute(
      "placeholder",
      "Ask codex, claude, and Antigravity",
    );
    // What stands in the message field is for the chat, not for one of them.
    expect(
      within(document.querySelector<HTMLElement>(".composer-box")!).queryByRole(
        "combobox",
      ),
    ).toBeNull();
    expect(screen.getByText("website · large · Ask first")).toBeVisible();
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
    expect(screen.queryByRole("combobox", { name: "Mode" })).toBeNull();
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
    expect(field()).toHaveAttribute(
      "placeholder",
      "Ask Antigravity and claude",
    );
    await click("Remove claude");
    expect(list("Mode")).toBeVisible();
    await say("Hello");
    expect(startConversation).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps the agents with the text, also when it was not sent", async () => {
    create.mockRejectedValueOnce(lost).mockResolvedValue(created);
    const { unmount } = render(<Page />);
    await userEvent.type(field(), "Hello");
    await bringIn("claude");
    unmount();
    localStorage.setItem("porta:draft:new", "Hello");
    render(<Page />);
    expect(screen.getByRole("button", { name: "Remove claude" })).toBeVisible();

    await say("Hello");
    await screen.findByRole("alert");
    expect(screen.getByText("To codex and claude")).toBeVisible();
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
    await screen.findByRole("alert");
    const [{ request }] = newChatOutbox.list(NEW_CHAT);
    delete request.others;
    unmount();
    render(<Page />);
    expect(screen.getByText("To codex")).toBeVisible();
    await click("Send again");
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("puts a message back with its agent, its folder and its access", async () => {
    create.mockRejectedValue(lost);
    render(<Page />);
    await choose("Folder", "porta");
    expect(onProjectChange).toHaveBeenLastCalledWith("porta");
    await choose("Access", "Edit files");
    await say("Hello");
    await screen.findByRole("alert");
    await choose("Agent", "claude");
    await choose("Folder", "website");
    await choose("Access", "Ask first");
    await userEvent.type(field(), "Go on");

    await click("Edit");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field()).toHaveValue("Hello\n\nGo on");
    expect(list("Agent")).toHaveTextContent("codex");
    expect(list("Folder")).toHaveTextContent("porta");
    expect(list("Access")).toHaveTextContent("Edit files");
  });

  it("does not work in another project when this one is not on the machine", async () => {
    create.mockResolvedValue(created);
    render(<Page project="mobile" />);
    expect(list("Folder")).toHaveTextContent("Choose a folder");
    expect(screen.getByPlaceholderText("Choose a folder first")).toBe(field());
    // The text is safe already.
    await say("Hello");
    expect(create).not.toHaveBeenCalled();

    await choose("Folder", "Other folder…");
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
    expect(list("Folder")).toHaveTextContent("Choose a folder");
    await userEvent.type(field(), "Hello");
    rerender(<Page />);
    expect(list("Folder")).toHaveTextContent("website");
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
    expect(list("Folder")).toBeDisabled();
    expect(list("Folder")).toHaveTextContent("No folder");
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
    expect(screen.getByPlaceholderText("Ask Antigravity")).toBe(field());

    // Antigravity has other projects, but not this one.
    rerender(page(false));
    expect(list("Folder")).toHaveTextContent("Choose a folder");
    expect(screen.getByPlaceholderText("Choose a folder first")).toBe(field());
    await say("Hello");
    expect(startConversation).not.toHaveBeenCalled();

    await choose("Folder", "website");
    await userEvent.type(field(), "{Enter}");
    expect(startConversation).toHaveBeenCalledExactlyOnceWith(
      "file:///work/website",
      true,
    );
  });

  it("does not take a folder of one agent over to one that cannot use it", async () => {
    render(<Page />);
    await choose("Folder", "Other folder…");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Path of the folder" }),
      "/work/mobile",
    );
    await choose("Agent", "claude");
    expect(list("Folder")).toHaveTextContent("Other folder…");
    await choose("Agent", "Antigravity");
    expect(list("Folder")).toHaveTextContent("website");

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
    expect(list("Folder")).toHaveTextContent("website");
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
      const workspaces = ["work/porta", "work/website", "old/website"].map(
        (path) => ({ uri: `file:///${path}`, name: path.split("/")[1] }),
      );
      const page = (project: string, known = workspaces) => (
        <Page {...{ first, agents, project, workspaces: known }} />
      );
      const { rerender, unmount } = render(page("website"));
      await say("Hello");
      await screen.findByRole("alert");
      const header = () =>
        document.querySelector(".message-header")?.textContent;
      expect(header()).toBe(here);
      rerender(page("porta"));
      expect(header()).toBe(elsewhere);

      // A copy of the project has the same name.
      rerender(page("website"));
      expect(header()).toBe(here);
      await choose("Folder", "website/old/website");
      expect(header()).toBe(elsewhere);

      // Nothing jumps while the page does not have its folders yet.
      unmount();
      render(page("website", []));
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

  it("says why the agent cannot be asked, and how to use others", () => {
    const { rerender } = render(<Page unavailable="Sign in first." />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign in first.");
    expect(field()).toBeDisabled();
    expect(screen.queryByText(/PORTA_AGENTS=/)).toBeNull();
    rerender(<Page />);
    expect(field()).toBeEnabled();
  });
});
