import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptItem } from "../contract";
import { useChatNotifications } from "../hooks/useChatNotifications";
import { newsOfChat, type ChatNews } from "../transforms/chatNews";
import { showBrowserNotification } from "../utils/browserNotifications";

vi.mock("../utils/browserNotifications");

const show = vi.mocked(showBrowserNotification);

const waitingCommand = (command = "npm install"): TranscriptItem => ({
  kind: "command",
  command,
  status: "waiting",
  approval: {
    id: `command:7:${command}`,
    kind: "command",
    title: "Run this command?",
    subject: command,
    options: [
      { id: "deny", label: "Reject", intent: "deny" },
      { id: "allow", label: "Approve", intent: "allow" },
    ],
  },
});
const answer = (text: string): TranscriptItem => ({
  kind: "agent_message",
  text,
});
const newsOf = (...items: TranscriptItem[]) => newsOfChat(items, "Build");

interface Props {
  news?: ChatNews;
  isRunning?: boolean;
  isListedAsRunning?: boolean;
  enabled?: boolean;
}
const open = (first: Props) => {
  const { rerender } = renderHook(
    ({ isRunning = false, enabled = true, ...props }: Props) =>
      useChatNotifications({ id: "c1", isRunning, enabled, ...props }),
    { initialProps: first },
  );
  return rerender;
};

beforeEach(() => void show.mockClear());

describe("useChatNotifications", () => {
  it("does not tell of a request that is there from the start", () => {
    const next = open({});
    next({ news: newsOf(waitingCommand()) });
    next({ news: newsOf(waitingCommand()) });
    expect(show).not.toHaveBeenCalled();
  });

  it("tells of a new request once", () => {
    const next = open({ news: newsOf() });
    next({ news: newsOf(waitingCommand("pnpm test")) });
    next({ news: newsOf(waitingCommand("pnpm test")) });
    expect(show).toHaveBeenCalledExactlyOnceWith({
      title: "Porta needs approval",
      body: "pnpm test",
      tag: "porta:c1:command:7:pnpm test",
    });
  });

  it.each<[string, Props, Props]>([
    ["the page", { isRunning: true }, { isRunning: false }],
    [
      "only the list",
      { isListedAsRunning: true },
      { isListedAsRunning: false },
    ],
  ])("tells once that the agent is done, as %s knows it", (_, during, after) => {
    const news = newsOf(answer("Build completed.\n\nAll tests pass."));
    const next = open({ news, ...during });
    next({ news, ...after });
    next({ news, ...after });
    expect(show).toHaveBeenCalledExactlyOnceWith({
      title: "Porta job finished",
      body: "Build completed. All tests pass.",
      tag: "porta:c1:run-finished",
    });
  });

  it("tells it only once, although the list hears of it later", () => {
    const news = newsOf(answer("Done."));
    const next = open({ news, isRunning: true, isListedAsRunning: true });
    next({ news, isRunning: false, isListedAsRunning: true });
    next({ news, isRunning: false, isListedAsRunning: false });
    expect(show).toHaveBeenCalledTimes(1);

    // The next turn counts again.
    next({ news, isRunning: true, isListedAsRunning: false });
    next({ news, isRunning: false, isListedAsRunning: false });
    expect(show).toHaveBeenCalledTimes(2);
  });

  it("says nothing when a turn has ended that nobody has to know of", () => {
    const finished = { title: "Codex job finished", body: "Done." };
    const about = (finishedId: string): ChatNews => ({
      requests: [],
      finished,
      finishedId,
    });
    const next = open({ news: about("run_1") });
    // An agent has read along, and had nothing to add.
    next({ news: about("run_1"), isRunning: true });
    next({ news: about("run_1") });
    // The human has stopped the next one.
    next({ news: { requests: [] }, isRunning: true });
    next({ news: { requests: [] } });
    expect(show).not.toHaveBeenCalled();

    next({ news: about("run_1"), isRunning: true });
    next({ news: about("run_3") });
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("does not make up for what happened while it was off", () => {
    const next = open({ news: newsOf(), enabled: false });
    next({ news: newsOf(waitingCommand()), enabled: false });
    next({ news: newsOf(waitingCommand()) });
    expect(show).not.toHaveBeenCalled();
  });
});
