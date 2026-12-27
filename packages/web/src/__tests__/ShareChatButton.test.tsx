import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { chatOutbox } from "../api/outboxes";
import { threadsApi } from "../api/threads";
import { ShareChatButton } from "../components/ShareChatButton";
import type { ThreadSummary } from "../contract";
import { environment } from "../test/threads";

vi.mock("../api/threads");

const create = vi.mocked(threadsApi.create);
const created = { thread: { id: "th_1" } as ThreadSummary, created: true };
const antigravity = {
  ...environment().agents[0],
  adapterId: "antigravity",
};
const agentsOff = [
  { adapterId: "codex", name: "Codex" },
  { adapterId: "claude-code", name: "Claude Code" },
];
const click = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

describe("ShareChatButton", () => {
  const onShared = vi.fn();

  const button = (isRunning: boolean) => (
    <ShareChatButton
      conversationId="conv-1"
      model="Large"
      isRunning={isRunning}
      environments={[environment({ agents: [antigravity], agentsOff })]}
      onShared={onShared}
    />
  );
  let view: ReturnType<typeof render>;

  beforeEach(async () => {
    vi.resetAllMocks();
    view = render(button(false));
    await click("Invite");
  });

  it("makes a thread from the conversation", async () => {
    create.mockResolvedValue(created);
    await click("Create thread");
    await waitFor(() => expect(onShared).toHaveBeenCalledWith(created.thread));
    expect(create).toHaveBeenCalledWith({
      agents: [
        {
          environmentId: "local",
          adapterId: "antigravity",
          nativeSessionId: "conv-1",
          model: "Large",
        },
      ],
    });
  });

  it("says before that there is nobody else to invite yet", () => {
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Codex and Claude Code are off.",
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("does not open the thread after the human has canceled", async () => {
    let answer!: (response: typeof created) => void;
    create.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await click("Create thread");
    await click("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    answer(created);
    await create.mock.results[0].value;
    await Promise.resolve();
    expect(onShared).not.toHaveBeenCalled();
  });

  it("can be opened again after the browser has closed it", async () => {
    // As it does with Escape, and with the back gesture of a phone.
    screen.getByRole<HTMLDialogElement>("dialog").close();
    await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
    await click("Invite");
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it("waits until Antigravity is done, because the thread cannot show that", async () => {
    view.rerender(button(true));
    const create = screen.getByRole("button", { name: "Create thread" });
    expect(create).toBeDisabled();
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Antigravity is still working in this chat.",
    );
    view.rerender(button(false));
    expect(create).toBeEnabled();
  });

  it("leaves no message behind that was not sent", async () => {
    vi.spyOn(api, "sendMessage").mockRejectedValue(new Error("offline"));
    const message = { clientMessageId: "m1", text: "Go" };
    await act(() =>
      chatOutbox.send("conv-1", { ...message, plannerType: "conversational" }),
    );
    const create = screen.getByRole("button", { name: "Create thread" });
    expect(create).toBeDisabled();
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "A message in this chat was not sent.",
    );
    act(() => chatOutbox.discard("conv-1", "m1"));
    expect(create).toBeEnabled();
  });

  it("starts afresh after a failure", async () => {
    create.mockRejectedValue(new Error("Antigravity is not running."));
    await click("Create thread");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Antigravity is not running.",
    );
    await click("Cancel");
    await click("Invite");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
