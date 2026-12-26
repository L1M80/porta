import { StrictMode, useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { threadsApi } from "../api/threads";
import { NewThread } from "../components/NewThread";
import { SessionOpener } from "../components/SessionOpener";
import type { AgentRef, EnvironmentInfo, ThreadSummary } from "../contract";
import { useImagePicker } from "../hooks/useImagePicker";
import { image, pick, previews, uploaded } from "../test/images";
import { environment } from "../test/threads";

vi.mock("../api/threads");

const create = vi.mocked(threadsApi.create);
const created = { thread: { id: "th_1" } as ThreadSummary, created: true };
const codex = { environmentId: "local", adapterId: "codex" };

beforeEach(() => {
  vi.resetAllMocks();
});

describe("NewThread", () => {
  const onCreated = vi.fn();

  function Page({
    environments,
    projectName = "website",
    agent = codex,
    text = "",
  }: {
    environments: EnvironmentInfo[];
    projectName?: string;
    agent?: AgentRef;
    text?: string;
  }) {
    const [draft, setDraft] = useState(text);
    return (
      <NewThread
        agent={agent}
        onAgentChange={() => {}}
        projectName={projectName}
        directory={{
          threads: [],
          environments,
          sessions: [],
          missing: [],
          workspaces: [
            { uri: "file:///work/porta", name: "porta" },
            { uri: "file:///work/website", name: "website" },
          ],
          refresh: () => {},
        }}
        picker={useImagePicker(null)}
        draft={draft}
        onDraftChange={setDraft}
        onCreated={onCreated}
      />
    );
  }

  it("asks in the folder of the current project", async () => {
    create.mockResolvedValue(created);
    render(<Page environments={[environment()]} />);
    const input = screen.getByRole("textbox", { name: "Message" });
    await userEvent.type(input, "Hello{Enter}");
    expect(create).toHaveBeenCalledWith({
      project: { name: "website", path: "/work/website" },
      agents: [{ ...codex, access: "ask", cwd: "/work/website" }],
      message: { text: "Hello", clientMessageId: expect.any(String) },
    });
    expect(onCreated).toHaveBeenCalledWith(created.thread);
    expect(input).toHaveValue("");
  });

  it("does not start a second thread when the first try got lost", async () => {
    create.mockRejectedValueOnce(new Error("The connection was lost."));
    create.mockResolvedValue(created);
    render(<Page environments={[environment()]} />);
    const input = screen.getByRole("textbox", { name: "Message" });
    await userEvent.type(input, "Hello{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The connection was lost.",
    );
    await userEvent.type(input, "{Enter}");

    const ids = create.mock.calls.map(
      ([body]) => body.message?.clientMessageId,
    );
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  });

  it("knows a message again that got lost before the page was changed", async () => {
    const send = async (agent: AgentRef) => {
      const page = render(
        <Page environments={[environment()]} agent={agent} text="Hello" />,
      );
      await userEvent.type(
        screen.getByRole("textbox", { name: "Message" }),
        "{Enter}",
      );
      page.unmount();
      return create.mock.lastCall![0].message?.clientMessageId;
    };
    create.mockRejectedValue(new Error("The connection was lost."));
    const id = await send(codex);
    expect(await send(codex)).toBe(id);
    // The first thread belongs to the other agent.
    const other = await send({ ...codex, adapterId: "claude" });
    expect(other).not.toBe(id);

    // It arrived. The same text means a new task from now on.
    create.mockResolvedValue(created);
    expect(await send({ ...codex, adapterId: "claude" })).toBe(other);
    expect(await send({ ...codex, adapterId: "claude" })).not.toBe(other);
  });

  it("begins with a picture, and knows it again when the first try got lost", async () => {
    create.mockRejectedValue(new Error("The connection was lost."));
    render(<Page environments={[environment()]} />);
    const send = async (times: number) => {
      await userEvent.click(screen.getByRole("button", { name: "Send" }));
      await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(times));
      await screen.findByRole("alert");
      return create.mock.lastCall![0].message!;
    };
    pick(image("a"));
    const first = await send(1);
    expect(first).toMatchObject({ text: "", images: [uploaded("a")] });
    expect(await send(2)).toEqual(first);

    // Another picture makes another message.
    pick(image("b"));
    const second = await send(3);
    expect(second.images).toEqual([uploaded("a"), uploaded("b")]);
    expect(second.clientMessageId).not.toBe(first.clientMessageId);

    create.mockResolvedValue(created);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalled());
    await vi.waitFor(() => expect(previews()).toHaveLength(0));
  });

  it("does not work in another project when this one is not on the machine", async () => {
    create.mockResolvedValue(created);
    render(<Page environments={[environment()]} projectName="mobile" />);
    const folder = screen.getByRole("combobox", { name: "Folder" });
    expect(folder).toHaveDisplayValue("Choose a folder");
    const input = screen.getByPlaceholderText("Choose a folder first");
    expect(input).toBeDisabled();

    await userEvent.selectOptions(folder, "Other folder…");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Path of the folder" }),
      "/work/mobile",
    );
    await userEvent.type(input, "Hello{Enter}");
    expect(create.mock.calls[0][0]).toMatchObject({
      agents: [{ cwd: "/work/mobile" }],
    });
    expect(create.mock.calls[0][0].project).toBeUndefined();
  });

  it("does not take the human away from what they have opened meanwhile", async () => {
    let answer!: (response: typeof created) => void;
    create.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { unmount } = render(<Page environments={[environment()]} />);
    await userEvent.type(
      screen.getByRole("textbox", { name: "Message" }),
      "Hello{Enter}",
    );
    unmount();
    answer(created);
    await create.mock.results[0].value;
    await Promise.resolve();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("says why the agent cannot be asked", () => {
    const offline = environment({ connected: false });
    render(<Page environments={[offline]} />);
    expect(screen.getByText("desktop is not connected.")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeDisabled();
  });
});

describe("SessionOpener", () => {
  const session = { ...codex, nativeSessionId: "s-1" };

  it("opens the session as a thread, once", async () => {
    create.mockResolvedValue(created);
    const onOpened = vi.fn();
    render(
      <StrictMode>
        <SessionOpener session={session} onOpened={onOpened} />
      </StrictMode>,
    );
    await vi.waitFor(() => expect(onOpened).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith({ agents: [session] });
    expect(onOpened.mock.calls).toEqual([[created.thread]]);
  });

  it("says why it cannot be opened, and tries again", async () => {
    create.mockRejectedValueOnce(new Error("Codex has no session s-1."));
    create.mockResolvedValue(created);
    const onOpened = vi.fn();
    render(<SessionOpener session={session} onOpened={onOpened} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Codex has no session s-1.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onOpened.mock.calls).toEqual([[created.thread]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
